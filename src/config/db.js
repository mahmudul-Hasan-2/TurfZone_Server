const { MongoClient } = require("mongodb");

let client;
let db;

const connectDB = async () => {
  if (db) return db;

  try {
    client = new MongoClient(process.env.MONGO_URI);
    await client.connect();
    db = client.db("turf_booking_db");

    // Unique email index on users
    await db.collection("users").createIndex({ email: 1 }, { unique: true });

    // Prevent double booking on same turf, date, and slot unless Cancelled
    await db.collection("bookings").createIndex(
      { turfId: 1, date: 1, timeSlot: 1 },
      {
        unique: true,
        partialFilterExpression: { status: { $ne: "Cancelled" } },
      },
    );

    console.log("MongoDB native driver connected and indexes ensured");
    return db;
  } catch (error) {
    console.error("MongoDB connection error:", error.message);
    process.exit(1);
  }
};

const getDB = () => {
  if (!db) {
    throw new Error("Database not initialized. Call connectDB first.");
  }
  return db;
};

module.exports = { connectDB, getDB };
