const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { getDB } = require("../config/db");
const { registerSchema, loginSchema } = require("../utils/validators");
const verifyToken = require("../middlewares/verifyToken");

const router = express.Router();

const signToken = (user) =>
  jwt.sign(
    { id: user._id.toString(), role: user.role, email: user.email },
    process.env.JWT_SECRET,
    { expiresIn: "7d" },
  );

router.post("/register", async (req, res) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res
        .status(400)
        .json({ message: "Validation failed", errors: parsed.error.flatten() });
    }

    const { name, email, password, role } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();
    const db = getDB();
    const users = db.collection("users");

    const existing = await users.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ message: "Email already registered" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const now = new Date();

    const newUserDoc = {
      name: name.trim(),
      email: normalizedEmail,
      password: hashedPassword,
      // Prevent self-assigning admin on public registration
      role: role === "owner" ? "owner" : "player",
      isBlocked: false,
      provider: "credentials",
      createdAt: now,
      updatedAt: now,
    };

    const result = await users.insertOne(newUserDoc);
    const createdUser = { ...newUserDoc, _id: result.insertedId };
    delete createdUser.password;

    const token = signToken(createdUser);
    return res.status(201).json({ token, user: createdUser });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: "Email already exists" });
    }
    return res
      .status(500)
      .json({ message: "Server error during registration" });
  }
});

router.post("/login", async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res
        .status(400)
        .json({ message: "Invalid email or password format" });
    }

    const { email, password } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();
    const db = getDB();

    const user = await db
      .collection("users")
      .findOne({ email: normalizedEmail });
    if (!user || !user.password) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    if (user.isBlocked) {
      return res.status(403).json({ message: "Your account is blocked" });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    const safeUser = { ...user };
    delete safeUser.password;

    const token = signToken(safeUser);
    return res.status(200).json({ token, user: safeUser });
  } catch (error) {
    return res.status(500).json({ message: "Server error during login" });
  }
});

router.get("/me", verifyToken, (req, res) => {
  return res.status(200).json({ user: req.user });
});

module.exports = router;
