<<<<<<< HEAD
import { MongoClient } from 'mongodb'
import { env } from './env.js'

let client
let db
export async function connectDb() {
  client = new MongoClient(env.mongoUri, { maxPoolSize: 20, serverSelectionTimeoutMS: 15000 })
  await client.connect()
  db = client.db(env.mongoDb)
  await ensureIndexes()
  return db
}
export const getDb = () => { if (!db) throw new Error('Database not connected'); return db }
export const col = (name) => getDb().collection(name)
export const closeDb = () => client?.close()

// Runs fn(session) inside a MongoDB transaction (Atlas). Falls back to no session when disabled.
export async function withTx(fn) {
  if (!env.useTx) return fn(undefined)
  const session = client.startSession()
  try {
    let result
    await session.withTransaction(async () => { result = await fn(session) })
    return result
  } finally { await session.endSession() }
}

export async function ensureIndexes() {
  const I = (name, spec, opts = {}) => getDb().collection(name).createIndex(spec, opts)
  await Promise.all([
    I('users', { email: 1 }),
    I('accounts', { userId: 1, isArchived: 1 }),
    I('transactions', { userId: 1, status: 1, date: -1 }),
    I('transactions', { userId: 1, accountId: 1 }),
    I('transactions', { userId: 1, categoryId: 1 }),
    I('categories', { userId: 1, section: 1, fieldKey: 1, nameKey: 1 }, { unique: true }),
    I('debts', { userId: 1 }), I('debtPayments', { userId: 1, debtId: 1 }),
    I('budgets', { userId: 1 }), I('goals', { userId: 1 }), I('recurring', { userId: 1 }),
    I('kitabLedgers', { userId: 1, isArchived: 1 }),
    I('kitabTransactions', { userId: 1, ledgerId: 1, transactionDate: -1 }),
    I('groups', { inviteCode: 1 }, { unique: true }),
    I('groupMembers', { groupId: 1, userId: 1 }, { unique: true }),
    I('groupMembers', { userId: 1, status: 1 }),
    I('groupTransactions', { groupId: 1, status: 1, transactionDate: -1 }),
    I('groupJoinRequests', { groupId: 1, userId: 1, status: 1 }),
    I('notifications', { userId: 1, createdAt: -1 }),
    I('activities', { userId: 1, at: -1 }), I('activities', { groupId: 1, at: -1 }),
    I('sessions', { userId: 1, deviceId: 1 }, { unique: true }),
    I('feedback', { userId: 1, createdAt: -1 }),
    I('friendships', { userIds: 1, status: 1 }),
    I('friendRequests', { toId: 1, status: 1 }), I('friendRequests', { fromId: 1, status: 1 }),
    I('friendRequests', { pairKey: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } }),
  ])
=======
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
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
}
