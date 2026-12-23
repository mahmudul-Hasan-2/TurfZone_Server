const express = require("express");
const Stripe = require("stripe");
const { getDB } = require("../config/db");
const { toObjectId, bookingSchema } = require("../utils/validators");
const verifyToken = require("../middlewares/verifyToken");
const verifyRole = require("../middlewares/verifyRole");

const router = express.Router();

const ACTIVE_BOOKING_STATUSES = ["Pending", "Paid", "Approved"];
const ALLOWED_STATUSES = [
  "Pending",
  "Paid",
  "Approved",
  "Completed",
  "Cancelled",
];

function getStripe() {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error("STRIPE_SECRET_KEY is missing in environment variables");
  }
  return new Stripe(secretKey);
}

function getUserObjectId(req) {
  return toObjectId(req.user?._id || req.user?.id);
}

// Create pending booking + Stripe checkout session (enforces no double booking)
router.post("/create-checkout", verifyToken, async (req, res) => {
  let createdBookingId = null;
  const db = getDB();
  const bookingsCollection = db.collection("bookings");

  try {
    const playerId = getUserObjectId(req);
    if (!playerId) {
      return res.status(401).json({ message: "Invalid user session" });
    }

    // Ensure date is in YYYY-MM-DD format on the client before sending
    const parsed = bookingSchema.safeParse(req.body);
    if (!parsed.success) {
      return res
        .status(400)
        .json({ message: "Validation failed", errors: parsed.error.flatten() });
    }

    const { turfId: rawTurfId, date, timeSlot } = parsed.data;
    const turfId = toObjectId(rawTurfId);
    if (!turfId) {
      return res.status(400).json({ message: "Invalid turf ID" });
    }

    const turf = await db.collection("turfs").findOne({ _id: turfId });
    if (!turf) {
      return res.status(404).json({ message: "Turf not found" });
    }

    if (
      Array.isArray(turf.slots) &&
      turf.slots.length > 0 &&
      !turf.slots.includes(timeSlot)
    ) {
      return res
        .status(400)
        .json({ message: "Selected time slot is not available for this turf" });
    }

    const totalPrice = Number(turf.pricePerHour);
    if (!Number.isFinite(totalPrice) || totalPrice <= 0) {
      return res
        .status(400)
        .json({ message: "Invalid turf hourly price configuration" });
    }

    if (!process.env.CLIENT_URL) {
      return res
        .status(500)
        .json({ message: "CLIENT_URL is not configured on server" });
    }

    const stripe = getStripe();

    const existingActiveBooking = await bookingsCollection.findOne({
      turfId,
      date,
      timeSlot,
      status: { $in: ACTIVE_BOOKING_STATUSES },
    });

    if (existingActiveBooking) {
      return res.status(409).json({
        message: `This time slot (${timeSlot}) is already booked for ${date}. Please pick another slot or date.`,
      });
    }

    const now = new Date();
    const bookingDoc = {
      turfId,
      turfName: turf.name,
      ownerId: turf.ownerId ? toObjectId(turf.ownerId) || turf.ownerId : null,
      playerId,
      playerEmail: req.user.email,
      date,
      timeSlot,
      totalPrice,
      status: "Pending",
      paymentStatus: "Unpaid",
      stripeSessionId: "",
      createdAt: now,
      updatedAt: now,
    };

    const insertResult = await bookingsCollection.insertOne(bookingDoc);
    createdBookingId = insertResult.insertedId;

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: req.user.email,
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: `${turf.name} (${date} | ${timeSlot})`,
              description: `${turf.sportType} - ${turf.location}`,
            },
            unit_amount: Math.round(totalPrice * 100),
          },
          quantity: 1,
        },
      ],
      metadata: {
        bookingId: createdBookingId.toString(),
        playerId: playerId.toString(),
      },
      success_url: `${process.env.CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.CLIENT_URL}/turfs/${rawTurfId}?payment=cancelled&bookingId=${createdBookingId.toString()}`,
    });

    await bookingsCollection.updateOne(
      { _id: createdBookingId },
      { $set: { stripeSessionId: session.id, updatedAt: new Date() } },
    );

    return res.status(201).json({
      bookingId: createdBookingId,
      checkoutUrl: session.url,
      sessionId: session.id,
    });
  } catch (error) {
    console.error("[POST /api/bookings/create-checkout]", error);

    if (createdBookingId) {
      await bookingsCollection
        .deleteOne({ _id: createdBookingId, status: "Pending" })
        .catch(() => {});
    }

    if (error.code === 11000) {
      return res.status(409).json({
        message:
          "Double booking prevented: this slot is already reserved for the selected date.",
      });
    }

    return res.status(500).json({
      message: "Failed to initiate checkout",
      detail: error.message,
    });
  }
});

// Verify payment on server via Stripe session ID before confirming booking
router.post("/verify-payment", verifyToken, async (req, res) => {
  try {
    const userId = getUserObjectId(req);
    if (!userId) {
      return res.status(401).json({ message: "Invalid user session" });
    }

    const { sessionId } = req.body;
    if (!sessionId || typeof sessionId !== "string") {
      return res.status(400).json({ message: "sessionId is required" });
    }

    const stripe = getStripe();
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (!session || session.payment_status !== "paid") {
      return res.status(400).json({ message: "Payment not verified as paid" });
    }

    const bookingId = toObjectId(session.metadata?.bookingId);
    if (!bookingId) {
      return res
        .status(400)
        .json({ message: "Invalid booking reference in session" });
    }

    const bookings = getDB().collection("bookings");
    const booking = await bookings.findOne({ _id: bookingId });
    if (!booking) {
      return res.status(404).json({ message: "Booking not found" });
    }

    const isOwnerOfBooking =
      booking.playerId?.toString() === userId.toString() ||
      req.user.role === "admin";
    if (!isOwnerOfBooking) {
      return res
        .status(403)
        .json({ message: "Not authorized to verify this booking payment" });
    }

    if (booking.stripeSessionId && booking.stripeSessionId !== session.id) {
      return res
        .status(400)
        .json({ message: "Session ID does not match this booking" });
    }

    if (booking.status === "Cancelled" && req.user.role !== "admin") {
      return res.status(409).json({
        message: "This booking was cancelled. Contact support or admin.",
      });
    }

    if (booking.paymentStatus !== "Paid") {
      await bookings.updateOne(
        { _id: bookingId },
        {
          $set: {
            paymentStatus: "Paid",
            status: booking.status === "Pending" ? "Paid" : booking.status,
            paidAt: new Date(),
            updatedAt: new Date(),
          },
        },
      );
    }

    const updated = await bookings.findOne({ _id: bookingId });
    return res.status(200).json({ message: "Payment verified", data: updated });
  } catch (error) {
    console.error("[POST /api/bookings/verify-payment]", error);
    return res
      .status(500)
      .json({ message: "Payment verification failed", detail: error.message });
  }
});

// Player booking & payment history
router.get("/my", verifyToken, async (req, res) => {
  try {
    const userId = getUserObjectId(req);
    if (!userId) {
      return res.status(401).json({ message: "Invalid user session" });
    }

    const list = await getDB()
      .collection("bookings")
      .find({ playerId: userId })
      .sort({ createdAt: -1 })
      .toArray();
    return res.status(200).json({ data: list });
  } catch (error) {
    return res.status(500).json({ message: "Failed to load your bookings" });
  }
});

// Owner bookings for their turfs
router.get(
  "/owner",
  verifyToken,
  verifyRole("owner", "admin"),
  async (req, res) => {
    try {
      const userId = getUserObjectId(req);
      if (!userId && req.user.role !== "admin") {
        return res.status(401).json({ message: "Invalid user session" });
      }

      const query = req.user.role === "admin" ? {} : { ownerId: userId };
      const list = await getDB()
        .collection("bookings")
        .find(query)
        .sort({ createdAt: -1 })
        .toArray();
      return res.status(200).json({ data: list });
    } catch (error) {
      return res.status(500).json({ message: "Failed to load owner bookings" });
    }
  },
);

// Status flow update (Approved, Completed, Cancelled)
router.patch("/:id/status", verifyToken, async (req, res) => {
  try {
    const userId = getUserObjectId(req);
    if (!userId) {
      return res.status(401).json({ message: "Invalid user session" });
    }

    const bookingId = toObjectId(req.params.id);
    if (!bookingId) {
      return res.status(400).json({ message: "Invalid booking ID" });
    }

    const { status } = req.body;
    if (!ALLOWED_STATUSES.includes(status)) {
      return res.status(400).json({ message: "Invalid booking status" });
    }

    const bookings = getDB().collection("bookings");
    const booking = await bookings.findOne({ _id: bookingId });
    if (!booking) {
      return res.status(404).json({ message: "Booking not found" });
    }

    const isPlayer = booking.playerId?.toString() === userId.toString();
    const isOwner = booking.ownerId?.toString() === userId.toString();
    const isAdmin = req.user.role === "admin";

    if ((status === "Paid" || status === "Pending") && !isAdmin) {
      return res.status(403).json({
        message:
          "Paid or Pending status can only be set by payment verification or admin",
      });
    }

    if (
      (status === "Approved" || status === "Completed") &&
      !isOwner &&
      !isAdmin
    ) {
      return res
        .status(403)
        .json({ message: "Only turf owner or admin can approve or complete" });
    }

    if (status === "Cancelled" && !isPlayer && !isOwner && !isAdmin) {
      return res
        .status(403)
        .json({ message: "Not allowed to cancel this booking" });
    }

    if (status === "Approved" && booking.paymentStatus !== "Paid" && !isAdmin) {
      return res
        .status(400)
        .json({ message: "Cannot approve an unpaid booking" });
    }

    if (status === "Completed" && booking.status !== "Approved" && !isAdmin) {
      return res
        .status(400)
        .json({ message: "Only an Approved booking can be marked Completed" });
    }

    await bookings.updateOne(
      { _id: bookingId },
      { $set: { status, updatedAt: new Date() } },
    );

    const updated = await bookings.findOne({ _id: bookingId });
    return res.status(200).json({ data: updated });
  } catch (error) {
    return res.status(500).json({ message: "Failed to update booking status" });
  }
});

module.exports = router;
