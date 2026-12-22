const express = require("express");
const Stripe = require("stripe");
const { getDB } = require("../config/db");
const { toObjectId, bookingSchema } = require("../utils/validators");
const verifyToken = require("../middlewares/verifyToken");
const verifyRole = require("../middlewares/verifyRole");

const router = express.Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const ACTIVE_BOOKING_STATUSES = ["Pending", "Paid", "Approved"];

// Create pending booking + Stripe checkout session (enforces no double booking)
router.post("/create-checkout", verifyToken, async (req, res) => {
  try {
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

    const db = getDB();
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

    // Business rule check: prevent double booking for active bookings
    const existingActiveBooking = await db.collection("bookings").findOne({
      turfId,
      date,
      timeSlot,
      status: { $in: ACTIVE_BOOKING_STATUSES },
    });

    if (existingActiveBooking) {
      return res
        .status(409)
        .json({ message: "This slot is already booked for the selected date" });
    }

    const totalPrice = Number(turf.pricePerHour);
    const now = new Date();

    const bookingDoc = {
      turfId,
      turfName: turf.name,
      ownerId: turf.ownerId,
      playerId: req.user._id,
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

    const insertResult = await db.collection("bookings").insertOne(bookingDoc);
    const bookingId = insertResult.insertedId;

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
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
        bookingId: bookingId.toString(),
      },
      success_url: `${process.env.CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.CLIENT_URL}/turfs/${rawTurfId}?payment=cancelled`,
    });

    await db
      .collection("bookings")
      .updateOne(
        { _id: bookingId },
        { $set: { stripeSessionId: session.id, updatedAt: new Date() } },
      );

    return res.status(201).json({
      bookingId,
      checkoutUrl: session.url,
      sessionId: session.id,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res
        .status(409)
        .json({ message: "Double booking prevented: slot already taken" });
    }
    return res
      .status(500)
      .json({ message: "Failed to initiate checkout", detail: error.message });
  }
});

// Verify payment on server via Stripe session ID before confirming booking
router.post("/verify-payment", verifyToken, async (req, res) => {
  try {
    const { sessionId } = req.body;
    if (!sessionId || typeof sessionId !== "string") {
      return res.status(400).json({ message: "sessionId is required" });
    }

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
    return res.status(500).json({ message: "Payment verification failed" });
  }
});

// Player booking & payment history
router.get("/my", verifyToken, async (req, res) => {
  try {
    const list = await getDB()
      .collection("bookings")
      .find({ playerId: req.user._id })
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
      const query = req.user.role === "admin" ? {} : { ownerId: req.user._id };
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
    const bookingId = toObjectId(req.params.id);
    if (!bookingId) {
      return res.status(400).json({ message: "Invalid booking ID" });
    }

    const { status } = req.body;
    const allowedStatuses = [
      "Pending",
      "Paid",
      "Approved",
      "Completed",
      "Cancelled",
    ];
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({ message: "Invalid booking status" });
    }

    const bookings = getDB().collection("bookings");
    const booking = await bookings.findOne({ _id: bookingId });
    if (!booking) {
      return res.status(404).json({ message: "Booking not found" });
    }

    const isPlayer = booking.playerId.toString() === req.user._id.toString();
    const isOwner = booking.ownerId?.toString() === req.user._id.toString();
    const isAdmin = req.user.role === "admin";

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
