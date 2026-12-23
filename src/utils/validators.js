const { ObjectId } = require("mongodb");
const { z } = require("zod");

const toObjectId = (id) => {
  if (!ObjectId.isValid(id)) return null;
  return new ObjectId(id);
};

const registerSchema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email(),
  password: z.string().min(6).max(100),
  role: z.enum(["player", "owner"]).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const turfSchema = z.object({
  name: z.string().min(2).max(120),
  location: z.string().min(2).max(150),
  sportType: z.enum(["Football", "Cricket", "Badminton", "Tennis", "Padel"]),
  pricePerHour: z.coerce.number().positive(),
  description: z.string().min(5).max(1000),
  imageUrl: z.string().optional().default(""),
  slots: z.array(z.string().min(3)).min(1),
});

const bookingSchema = z.object({
  turfId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format"),
  timeSlot: z.string().min(3),
});

module.exports = {
  toObjectId,
  registerSchema,
  loginSchema,
  turfSchema,
  bookingSchema,
};
