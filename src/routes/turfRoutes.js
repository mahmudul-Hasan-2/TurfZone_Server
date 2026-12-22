const express = require("express");
const { getDB } = require("../config/db");
const { toObjectId, turfSchema } = require("../utils/validators");
const verifyToken = require("../middlewares/verifyToken");
const verifyRole = require("../middlewares/verifyRole");

const router = express.Router();

// Public listing with server-side search, filter, sort, and pagination
router.get("/", async (req, res) => {
  try {
    const db = getDB();
    const turfs = db.collection("turfs");

    const {
      q = "",
      sportType = "",
      location = "",
      sort = "newest",
      page = "1",
      limit = "6",
    } = req.query;

    const filter = {};

    if (q.trim()) {
      filter.$or = [
        { name: { $regex: q.trim(), $options: "i" } },
        { location: { $regex: q.trim(), $options: "i" } },
      ];
    }

    if (sportType && sportType !== "All") {
      filter.sportType = sportType;
    }

    if (location.trim()) {
      filter.location = { $regex: location.trim(), $options: "i" };
    }

    let sortOption = { createdAt: -1 };
    if (sort === "price_asc") sortOption = { pricePerHour: 1 };
    if (sort === "price_desc") sortOption = { pricePerHour: -1 };

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(limit, 10) || 6));
    const skip = (pageNum - 1) * limitNum;

    const [items, total] = await Promise.all([
      turfs.find(filter).sort(sortOption).skip(skip).limit(limitNum).toArray(),
      turfs.countDocuments(filter),
    ]);

    return res.status(200).json({
      data: items,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch turfs" });
  }
});

// Single turf details
router.get("/:id", async (req, res) => {
  try {
    const turfId = toObjectId(req.params.id);
    if (!turfId) {
      return res.status(400).json({ message: "Invalid turf ID" });
    }

    const turf = await getDB().collection("turfs").findOne({ _id: turfId });
    if (!turf) {
      return res.status(404).json({ message: "Turf not found" });
    }

    return res.status(200).json({ data: turf });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch turf details" });
  }
});

// Create turf (owner or admin)
router.post(
  "/",
  verifyToken,
  verifyRole("owner", "admin"),
  async (req, res) => {
    try {
      const parsed = turfSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Validation failed",
          errors: parsed.error.flatten(),
        });
      }

      const now = new Date();
      const doc = {
        ...parsed.data,
        ownerId: req.user._id,
        createdAt: now,
        updatedAt: now,
      };

      const result = await getDB().collection("turfs").insertOne(doc);
      return res.status(201).json({ data: { ...doc, _id: result.insertedId } });
    } catch (error) {
      return res.status(500).json({ message: "Failed to create turf" });
    }
  },
);

// Update turf (owner of the turf or admin)
router.patch(
  "/:id",
  verifyToken,
  verifyRole("owner", "admin"),
  async (req, res) => {
    try {
      const turfId = toObjectId(req.params.id);
      if (!turfId) {
        return res.status(400).json({ message: "Invalid turf ID" });
      }

      const turfs = getDB().collection("turfs");
      const existing = await turfs.findOne({ _id: turfId });
      if (!existing) {
        return res.status(404).json({ message: "Turf not found" });
      }

      const isOwner = existing.ownerId.toString() === req.user._id.toString();
      const isAdmin = req.user.role === "admin";
      if (!isOwner && !isAdmin) {
        return res
          .status(403)
          .json({ message: "Forbidden: You can only edit your own turf" });
      }

      const parsed = turfSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Validation failed",
          errors: parsed.error.flatten(),
        });
      }

      const updateDoc = {
        ...parsed.data,
        updatedAt: new Date(),
      };

      await turfs.updateOne({ _id: turfId }, { $set: updateDoc });
      const updated = await turfs.findOne({ _id: turfId });

      return res.status(200).json({ data: updated });
    } catch (error) {
      return res.status(500).json({ message: "Failed to update turf" });
    }
  },
);

// Delete turf (owner of the turf or admin)
router.delete(
  "/:id",
  verifyToken,
  verifyRole("owner", "admin"),
  async (req, res) => {
    try {
      const turfId = toObjectId(req.params.id);
      if (!turfId) {
        return res.status(400).json({ message: "Invalid turf ID" });
      }

      const turfs = getDB().collection("turfs");
      const existing = await turfs.findOne({ _id: turfId });
      if (!existing) {
        return res.status(404).json({ message: "Turf not found" });
      }

      const isOwner = existing.ownerId.toString() === req.user._id.toString();
      const isAdmin = req.user.role === "admin";
      if (!isOwner && !isAdmin) {
        return res
          .status(403)
          .json({ message: "Forbidden: You can only delete your own turf" });
      }

      await turfs.deleteOne({ _id: turfId });
      return res.status(200).json({ message: "Turf deleted successfully" });
    } catch (error) {
      return res.status(500).json({ message: "Failed to delete turf" });
    }
  },
);

module.exports = router;
