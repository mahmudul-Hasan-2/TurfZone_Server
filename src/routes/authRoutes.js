const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { getDB } = require("../config/db");
const { registerSchema, loginSchema } = require("../utils/validators");
const verifyToken = require("../middlewares/verifyToken");
const { OAuth2Client } = require("google-auth-library");

const router = express.Router();

const isProd = process.env.NODE_ENV === "production";

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const cookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: isProd ? "none" : "lax",
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  path: "/",
};

const signToken = (user) =>
  jwt.sign(
    { id: user._id.toString(), role: user.role, email: user.email },
    process.env.JWT_SECRET,
    { expiresIn: "7d" },
  );

const setAuthCookie = (res, token) => {
  res.cookie("token", token, cookieOptions);
};

router.post("/google", async (req, res) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID) {
      return res
        .status(500)
        .json({ message: "Google authentication is not configured" });
    }

    const { credential } = req.body;
    if (!credential || typeof credential !== "string") {
      return res.status(400).json({ message: "Google credential is required" });
    }

    // Verify the ID token directly with Google
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();
    if (!payload || !payload.email || !payload.email_verified) {
      return res
        .status(401)
        .json({ message: "Google account email is not verified" });
    }

    const normalizedEmail = payload.email.toLowerCase().trim();
    const googleId = payload.sub;
    const db = getDB();
    const users = db.collection("users");

    let user = await users.findOne({ email: normalizedEmail });

    if (user) {
      if (user.isBlocked) {
        return res.status(403).json({ message: "Your account is blocked" });
      }

      // Sync missing avatar or googleId safely
      const updates = {};
      if (!user.avatar && payload.picture) updates.avatar = payload.picture;
      if (!user.googleId && googleId) updates.googleId = googleId;

      if (Object.keys(updates).length > 0) {
        updates.updatedAt = new Date();
        await users.updateOne({ _id: user._id }, { $set: updates });
        user = { ...user, ...updates };
      }
    } else {
      const now = new Date();
      const newUserDoc = {
        name: (payload.name || normalizedEmail.split("@")[0]).trim(),
        email: normalizedEmail,
        password: null, // Google-only user
        avatar: payload.picture || "",
        googleId,
        role: "player", // Safe default; prevent self-assigning admin/owner
        isBlocked: false,
        provider: "google",
        createdAt: now,
        updatedAt: now,
      };

      try {
        const result = await users.insertOne(newUserDoc);
        user = { ...newUserDoc, _id: result.insertedId };
      } catch (insertError) {
        // Handle race condition if another request inserted the same email simultaneously
        if (insertError.code === 11000) {
          user = await users.findOne({ email: normalizedEmail });
          if (user?.isBlocked) {
            return res.status(403).json({ message: "Your account is blocked" });
          }
        } else {
          throw insertError;
        }
      }
    }

    const safeUser = { ...user };
    delete safeUser.password;

    const token = signToken(safeUser);
    setAuthCookie(res, token);

    return res.status(200).json({ user: safeUser });
  } catch (error) {
    console.error("Google auth error:", error.message);
    return res.status(401).json({ message: "Invalid or expired Google token" });
  }
});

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
    setAuthCookie(res, token);

    return res.status(201).json({ user: createdUser });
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
    setAuthCookie(res, token);

    return res.status(200).json({ user: safeUser });
  } catch (error) {
    return res.status(500).json({ message: "Server error during login" });
  }
});

router.post("/logout", (req, res) => {
  res.clearCookie("token", {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? "none" : "lax",
    path: "/",
  });
  return res.status(200).json({ message: "Logged out successfully" });
});

router.get("/me", verifyToken, (req, res) => {
  return res.status(200).json({ user: req.user });
});

module.exports = router;
