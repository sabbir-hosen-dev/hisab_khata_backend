import { MongoClient } from "mongodb";
import { env } from "./env.js";

let client;
let db;

function getDb() {
  if (!db) {
    throw new Error("Database is not connected. Call connectDb() first.");
  }
  return db;
}
// hi

export async function connectDb() {
  try {
    client = new MongoClient(env.mongoUri, {
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 15000,
    });

    await client.connect();
    db = client.db(env.mongoDb);

    console.log("MongoDB connected successfully");

    await ensureIndexes();

    console.log("MongoDB indexes ensured");
    return db;
  } catch (err) {
    console.error("MongoDB connect failed:", err.message);
    throw err;
  }
}

export const col = (name) => getDb().collection(name);

export const closeDb = async () => {
  await client?.close();
  client = undefined;
  db = undefined;
};

// Runs fn(session) inside a MongoDB transaction.
export async function withTx(fn) {
  if (!env.useTx) return fn(undefined);

  const session = client.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      result = await fn(session);
    });

    return result;
  } finally {
    await session.endSession();
  }
}

export async function ensureIndexes() {
  const I = (name, spec, opts = {}) =>
    getDb().collection(name).createIndex(spec, opts);

  await Promise.all([
    I("users", { email: 1 }),
    I("accounts", { userId: 1, isArchived: 1 }),
    I("transactions", { userId: 1, status: 1, date: -1 }),
    I("transactions", { userId: 1, accountId: 1 }),
    I("transactions", { userId: 1, categoryId: 1 }),
    I(
      "categories",
      { userId: 1, section: 1, fieldKey: 1, nameKey: 1 },
      { unique: true },
    ),
    I("debts", { userId: 1 }),
    I("debtPayments", { userId: 1, debtId: 1 }),
    I("budgets", { userId: 1 }),
    I("goals", { userId: 1 }),
    I("recurring", { userId: 1 }),
    I("kitabLedgers", { userId: 1, isArchived: 1 }),
    I("kitabTransactions", {
      userId: 1,
      ledgerId: 1,
      transactionDate: -1,
    }),
    I("groups", { inviteCode: 1 }, { unique: true }),
    I("groupMembers", { groupId: 1, userId: 1 }, { unique: true }),
    I("groupMembers", { userId: 1, status: 1 }),
    I("groupTransactions", {
      groupId: 1,
      status: 1,
      transactionDate: -1,
    }),
    I("groupJoinRequests", { groupId: 1, userId: 1, status: 1 }),
    I("notifications", { userId: 1, createdAt: -1 }),
    I("activities", { userId: 1, at: -1 }),
    I("activities", { groupId: 1, at: -1 }),
    I("sessions", { userId: 1, deviceId: 1 }, { unique: true }),
    I("feedback", { userId: 1, createdAt: -1 }),
    I("friendships", { userIds: 1, status: 1 }),
    I("friendRequests", { toId: 1, status: 1 }),
    I("friendRequests", { fromId: 1, status: 1 }),
    I(
      "friendRequests",
      { pairKey: 1 },
      {
        unique: true,
        partialFilterExpression: { status: "pending" },
      },
    ),
  ]);
}
