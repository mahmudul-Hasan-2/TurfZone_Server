const jwt = require("jsonwebtoken");
const { getDB } = require("../config/db");
const { toObjectId } = require("../utils/validators");

const verifyToken = async (req, res, next) => {
  // 1. Read token from HttpOnly cookie
  let token = req.cookies?.token;

  // 2. Optional fallback: Bearer header (useful for Postman/API testing)
  if (!token && req.headers.authorization?.startsWith("Bearer ")) {
    token = req.headers.authorization.split(" ")[1];
  }

  if (!token) {
    return res.status(401).json({ message: "Unauthorized: No token provided" });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const userId = toObjectId(decoded.id);

    if (!userId) {
      return res
        .status(401)
        .json({ message: "Unauthorized: Invalid token payload" });
    }

    const db = getDB();
    const user = await db
      .collection("users")
      .findOne({ _id: userId }, { projection: { password: 0 } });

    if (!user) {
      return res.status(401).json({ message: "Unauthorized: User not found" });
    }
    if (user.isBlocked) {
      return res
        .status(403)
        .json({ message: "Forbidden: Your account is blocked" });
    }

    req.user = user;
    next();
  } catch (error) {
    return res
      .status(401)
      .json({ message: "Unauthorized: Invalid or expired token" });
  }
};

module.exports = verifyToken;
