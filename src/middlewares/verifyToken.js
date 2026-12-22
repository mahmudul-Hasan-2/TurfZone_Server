const jwt = require("jsonwebtoken");
const { getDB } = require("../config/db");
const { toObjectId } = require("../utils/validators");

const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized: No token provided" });
  }

  const token = authHeader.split(" ")[1];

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
