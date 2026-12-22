const express = require("express");
const { getDB } = require("../config/db");
const { toObjectId } = require("../utils/validators");
const verifyToken = require("../middlewares/verifyToken");
const verifyRole = require("../middlewares/verifyRole");

const router = express.Router();

// All routes in this file require valid JWT + admin role
router.use(verifyToken, verifyRole("admin"));

// Admin dashboard stats overview
router.get("/overview", async (req, res) => {
  try {
    const db = getDB();

    const [totalUsers, totalTurfs, totalBookings, paidBookings] =
      await Promise.all([
        db.collection("users").countDocuments(),
        db.collection("turfs").countDocuments(),
        db.collection("bookings").countDocuments(),
        db.collection("bookings").find({ paymentStatus: "Paid" }).toArray(),
      ]);

    const totalRevenue = paidBookings.reduce(
      (sum, item) => sum + (Number(item.totalPrice) || 0),
      0,
    );

    return res.status(200).json({
      stats: {
        totalUsers,
        totalTurfs,
        totalBookings,
        paidBookingsCount: paidBookings.length,
        totalRevenue,
      },
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to load admin overview" });
  }
});

// View all users
router.get("/users", async (req, res) => {
  try {
    const users = await getDB()
      .collection("users")
      .find({}, { projection: { password: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ data: users });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch users" });
  }
});

// Change a user's role
router.patch("/users/:id/role", async (req, res) => {
  try {
    const targetUserId = toObjectId(req.params.id);
    if (!targetUserId) {
      return res.status(400).json({ message: "Invalid user ID" });
    }

    const { role } = req.body;
    if (!["player", "owner", "admin"].includes(role)) {
      return res
        .status(400)
        .json({ message: "Role must be player, owner, or admin" });
    }

    const users = getDB().collection("users");
    const existing = await users.findOne({ _id: targetUserId });
    if (!existing) {
      return res.status(404).json({ message: "User not found" });
    }

    await users.updateOne(
      { _id: targetUserId },
      { $set: { role, updatedAt: new Date() } },
    );

    const updated = await users.findOne(
      { _id: targetUserId },
      { projection: { password: 0 } },
    );
    return res
      .status(200)
      .json({ message: "User role updated", data: updated });
  } catch (error) {
    return res.status(500).json({ message: "Failed to update user role" });
  }
});

// Block or unblock a user
router.patch("/users/:id/block", async (req, res) => {
  try {
    const targetUserId = toObjectId(req.params.id);
    if (!targetUserId) {
      return res.status(400).json({ message: "Invalid user ID" });
    }

    if (targetUserId.toString() === req.user._id.toString()) {
      return res
        .status(400)
        .json({ message: "Admin cannot block their own account" });
    }

    const { isBlocked } = req.body;
    if (typeof isBlocked !== "boolean") {
      return res.status(400).json({ message: "isBlocked must be a boolean" });
    }

    const users = getDB().collection("users");
    const existing = await users.findOne({ _id: targetUserId });
    if (!existing) {
      return res.status(404).json({ message: "User not found" });
    }

    await users.updateOne(
      { _id: targetUserId },
      { $set: { isBlocked, updatedAt: new Date() } },
    );

    const updated = await users.findOne(
      { _id: targetUserId },
      { projection: { password: 0 } },
    );
    return res.status(200).json({
      message: isBlocked ? "User blocked" : "User unblocked",
      data: updated,
    });
  } catch (error) {
    return res
      .status(500)
      .json({ message: "Failed to update user block status" });
  }
});

// View all payments and bookings
router.get("/payments", async (req, res) => {
  try {
    const bookings = await getDB()
      .collection("bookings")
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ data: bookings });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch payments" });
  }
});

module.exports = router;
