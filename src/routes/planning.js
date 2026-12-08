import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import {
  cleanString,
  escapeRegex,
  parseNonNegativeAmount,
  parsePositiveAmount,
  todayIsoDate,
  toObjectId,
} from '../middleware/validate.js';
import { processDueRecurringForUser } from '../lib/recur.js';

const router = Router();
router.use(requireAuth);

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// --- BUDGETS ---
router.get('/budgets', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const monthPrefix = String(req.query.month || todayIsoDate().slice(0, 7));

    const budgets = await db.collection('budgets').find({ userId: uid }).sort({ createdAt: 1 }).toArray();

    const expenses = await db
      .collection('transactions')
      .find({
        userId: uid,
        type: 'expense',
        deletedAt: null,
        date: { $regex: `^${escapeRegex(monthPrefix)}` },
      })
      .toArray();

    const totalMonthlyExpense = expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    const byCat = {};
    for (const e of expenses) {
      byCat[e.category] = (byCat[e.category] || 0) + (Number(e.amount) || 0);
    }

    const enriched = budgets.map((b) => {
      const spent = round2(b.category === 'ALL' ? totalMonthlyExpense : byCat[b.category] || 0);
      const remaining = round2(b.amount - spent);
      const percentUsed = b.amount > 0 ? Math.round((spent / b.amount) * 100) : 0;
      return {
        ...b,
        spent,
        remaining,
        percentUsed,
        isExceeded: spent > b.amount,
        isWarning: percentUsed >= 80 && spent <= b.amount,
      };
    });

    res.json({ ok: true, month: monthPrefix, budgets: enriched });
  } catch (err) {
    next(err);
  }
});

router.post('/budgets', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const category = cleanString(req.body.category || 'ALL', 80);
    const amount = parsePositiveAmount(req.body.amount, 'বাজেটের পরিমাণ');
    const period = cleanString(req.body.period || 'monthly', 20);
    const now = new Date();

    const existing = await db.collection('budgets').findOne({ userId: uid, period, category });
    if (existing) {
      await db.collection('budgets').updateOne(
        { _id: existing._id },
        { $set: { amount, updatedAt: now } }
      );
      const updated = await db.collection('budgets').findOne({ _id: existing._id });
      return res.json({ ok: true, budget: updated });
    }

    const doc = { userId: uid, category, amount, period, createdAt: now, updatedAt: now };
    const result = await db.collection('budgets').insertOne(doc);
    res.status(201).json({ ok: true, budget: { _id: result.insertedId, ...doc } });
  } catch (err) {
    next(err);
  }
});

router.delete('/budgets/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const _id = toObjectId(req.params.id, 'বাজেট ID');
    await db.collection('budgets').deleteOne({ _id, userId: req.user.uid });
    res.json({ ok: true, message: 'বাজেট মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

// --- SAVINGS GOALS ---
router.get('/savings', async (req, res, next) => {
  try {
    const db = getDb();
    const goals = await db
      .collection('savingsGoals')
      .find({ userId: req.user.uid })
      .sort({ createdAt: -1 })
      .toArray();

    const enriched = goals.map((g) => {
      const remaining = Math.max(0, round2(g.targetAmount - g.savedAmount));
      const progress =
        g.targetAmount > 0 ? Math.min(100, Math.round((g.savedAmount / g.targetAmount) * 100)) : 0;
      return { ...g, remainingAmount: remaining, progress };
    });

    res.json({ ok: true, goals: enriched });
  } catch (err) {
    next(err);
  }
});

router.post('/savings', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const name = cleanString(req.body.name, 100);
    if (!name) return res.status(400).json({ ok: false, message: 'সঞ্চয় লক্ষ্যের নাম লিখুন।' });

    const targetAmount = parsePositiveAmount(req.body.targetAmount, 'লক্ষ্যমাত্রা');
    const savedAmount = parseNonNegativeAmount(req.body.savedAmount ?? 0, 'জমাকৃত টাকা');
    const now = new Date();

    const doc = {
      userId: uid,
      name,
      targetAmount,
      savedAmount,
      targetDate: cleanString(req.body.targetDate, 20),
      icon: cleanString(req.body.icon || 'piggy-bank', 40),
      color: cleanString(req.body.color || '#16a34a', 20),
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('savingsGoals').insertOne(doc);
    res.status(201).json({ ok: true, goal: { _id: result.insertedId, ...doc } });
  } catch (err) {
    next(err);
  }
});

router.post('/savings/:id/contribute', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'সঞ্চয় ID');

    const goal = await db.collection('savingsGoals').findOne({ _id, userId: uid });
    if (!goal) return res.status(404).json({ ok: false, message: 'সঞ্চয় লক্ষ্য পাওয়া যায়নি।' });

    const action = String(req.body.action || 'deposit'); // 'deposit' | 'withdraw'
    const amount = parsePositiveAmount(req.body.amount, 'টাকার পরিমাণ');
    const now = new Date();

    if (action === 'withdraw' && amount > goal.savedAmount) {
      return res.status(400).json({ ok: false, message: 'সঞ্চয়ে পর্যাপ্ত টাকা নেই।' });
    }

    const delta = action === 'withdraw' ? -amount : amount;
    const nextSaved = round2(goal.savedAmount + delta);

    // Optional internal account allocation (does NOT create artificial income/expense)
    if (req.body.accountId) {
      const accountId = toObjectId(req.body.accountId, 'অ্যাকাউন্ট ID');
      const accDelta = action === 'withdraw' ? amount : -amount;
      await db.collection('accounts').updateOne(
        { _id: accountId, userId: uid },
        { $inc: { currentBalance: accDelta }, $set: { updatedAt: now } }
      );
    }

    await db.collection('savingsGoals').updateOne(
      { _id, userId: uid },
      { $set: { savedAmount: nextSaved, updatedAt: now } }
    );

    const updated = await db.collection('savingsGoals').findOne({ _id });
    res.json({ ok: true, goal: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/savings/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const _id = toObjectId(req.params.id, 'সঞ্চয় ID');
    await db.collection('savingsGoals').deleteOne({ _id, userId: req.user.uid });
    res.json({ ok: true, message: 'সঞ্চয় লক্ষ্য মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

// --- RECURRING TRANSACTIONS ---
router.get('/recurring', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    await processDueRecurringForUser(db, uid);
    const items = await db.collection('recurring').find({ userId: uid }).sort({ nextRunDate: 1 }).toArray();
    res.json({ ok: true, recurring: items });
  } catch (err) {
    next(err);
  }
});

router.post('/recurring', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const type = String(req.body.type || '').trim();
    if (!['income', 'expense'].includes(type)) {
      return res.status(400).json({ ok: false, message: 'লেনদেনের ধরন সঠিক নয়।' });
    }

    const title = cleanString(req.body.title, 120);
    const category = cleanString(req.body.category, 80);
    if (!title || !category) {
      return res.status(400).json({ ok: false, message: 'শিরোনাম ও ক্যাটাগরি লিখুন।' });
    }

    const amount = parsePositiveAmount(req.body.amount, 'টাকার পরিমাণ');
    const accountId = req.body.accountId ? toObjectId(req.body.accountId, 'অ্যাকাউন্ট ID') : null;
    const now = new Date();

    const doc = {
      userId: uid,
      type,
      title,
      category,
      amount,
      accountId,
      frequency: cleanString(req.body.frequency || 'monthly', 20),
      customDays: Math.max(1, Number(req.body.customDays) || 30),
      nextRunDate: cleanString(req.body.nextRunDate || todayIsoDate(), 20),
      note: cleanString(req.body.note, 500),
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('recurring').insertOne(doc);
    res.status(201).json({ ok: true, item: { _id: result.insertedId, ...doc } });
  } catch (err) {
    next(err);
  }
});

router.patch('/recurring/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'রিকারিং ID');

    const updates = { updatedAt: new Date() };
    if (req.body.title !== undefined) updates.title = cleanString(req.body.title, 120);
    if (req.body.amount !== undefined) updates.amount = parsePositiveAmount(req.body.amount);
    if (req.body.frequency !== undefined) updates.frequency = cleanString(req.body.frequency, 20);
    if (req.body.nextRunDate !== undefined) updates.nextRunDate = cleanString(req.body.nextRunDate, 20);
    if (req.body.isActive !== undefined) updates.isActive = Boolean(req.body.isActive);

    await db.collection('recurring').updateOne({ _id, userId: uid }, { $set: updates });
    const updated = await db.collection('recurring').findOne({ _id });
    res.json({ ok: true, item: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/recurring/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const _id = toObjectId(req.params.id, 'রিকারিং ID');
    await db.collection('recurring').deleteOne({ _id, userId: req.user.uid });
    res.json({ ok: true, message: 'রিকারিং শিডিউল মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

export default router;
