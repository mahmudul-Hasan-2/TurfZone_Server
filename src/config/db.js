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

    const bookingsCollection = db.collection("bookings");

    // Drop old partial index if it was created earlier with an invalid filter
    await bookingsCollection
      .dropIndex("turfId_1_date_1_timeSlot_1")
      .catch(() => {});

    // Prevent double booking on same turf, date, and slot for active bookings
    await bookingsCollection.createIndex(
      { turfId: 1, date: 1, timeSlot: 1 },
      {
        name: "turfId_1_date_1_timeSlot_1",
        unique: true,
        partialFilterExpression: {
          status: { $in: ["Pending", "Paid", "Approved"] },
        },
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
