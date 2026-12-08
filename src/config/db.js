import { MongoClient } from 'mongodb';
import { env } from './env.js';

let client = null;
let dbInstance = null;

export async function connectDb() {
  if (dbInstance) return dbInstance;

  client = new MongoClient(env.mongodbUri, {
    maxPoolSize: 20,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 8000,
  });

  await client.connect();
  dbInstance = client.db(env.mongodbDbName);
  await ensureIndexes(dbInstance);
  return dbInstance;
}

export function getDb() {
  if (!dbInstance) {
    throw new Error('MongoDB is not initialized. Call connectDb() first.');
  }
  return dbInstance;
}

export function getMongoClient() {
  return client;
}

export async function closeDb() {
  if (client) {
    await client.close();
    client = null;
    dbInstance = null;
  }
}

export async function ensureIndexes(db) {
  await Promise.all([
    // Users
    db.collection('users').createIndex({ uid: 1 }, { unique: true }),
    db.collection('users').createIndex({ emailLower: 1 }, { sparse: true }),
    db.collection('users').createIndex({ phone: 1 }, { sparse: true }),

    // Personal Accounts (Amar Hisab)
    db.collection('accounts').createIndex({ userId: 1, isArchived: 1, createdAt: 1 }),

    // Personal Transactions (Amar Hisab)
    db.collection('transactions').createIndex({ userId: 1, deletedAt: 1, date: -1, createdAt: -1 }),
    db.collection('transactions').createIndex({ userId: 1, accountId: 1, deletedAt: 1 }),
    db.collection('transactions').createIndex({ userId: 1, category: 1, deletedAt: 1 }),
    db.collection('transactions').createIndex(
      { userId: 1, clientRequestId: 1 },
      { unique: true, sparse: true }
    ),

    // Personal Debts (Amar Hisab - আমি পাবো / আমাকে দিতে হবে)
    db.collection('debts').createIndex({ userId: 1, direction: 1, status: 1, updatedAt: -1 }),

    // Hisab Kitab (100% Isolated Personal Ledgers)
    db.collection('hisabKitabLedgers').createIndex({ userId: 1, isArchived: 1, updatedAt: -1 }),
    db.collection('hisabKitabTransactions').createIndex({ userId: 1, ledgerId: 1, transactionDate: -1, createdAt: -1 }),

    // Planning: Budgets, Savings, Recurring
    db.collection('budgets').createIndex({ userId: 1, period: 1, category: 1 }),
    db.collection('savingsGoals').createIndex({ userId: 1, createdAt: -1 }),
    db.collection('recurring').createIndex({ userId: 1, isActive: 1, nextRunDate: 1 }),

    // Group Hisab
    db.collection('groups').createIndex({ 'members.uid': 1, deletedAt: 1, updatedAt: -1 }),
    db.collection('groups').createIndex({ inviteCode: 1 }, { unique: true }),
    db.collection('groups').createIndex({ pairKey: 1 }, { unique: true, sparse: true }),
    db.collection('groupTransactions').createIndex({ groupId: 1, deletedAt: 1, date: -1, createdAt: -1 }),
    db.collection('groupSettlements').createIndex({ groupId: 1, date: -1, createdAt: -1 }),

    // Friends
    db.collection('friendRequests').createIndex({ fromUid: 1, toUid: 1, status: 1 }),
    db.collection('friendRequests').createIndex({ toUid: 1, status: 1, createdAt: -1 }),

    // Global Custom Values ("অন্যান্য")
    db.collection('customValues').createIndex(
      { userId: 1, section: 1, fieldKey: 1, normalizedName: 1 },
      { unique: true }
    ),

    // Notifications & Activity Logs
    db.collection('notifications').createIndex({ userId: 1, isRead: 1, createdAt: -1 }),
    db.collection('activity').createIndex({ userId: 1, createdAt: -1 }),
  ]);
}
