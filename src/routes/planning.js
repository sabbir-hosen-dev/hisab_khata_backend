<<<<<<< HEAD
import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, notFound, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { amount, clientId, dateStr, idStr, text } from '../lib/schemas.js'
import { budgetRange, budgetSpent, ensureDefaultAccount } from '../lib/personal.js'
import { notify } from '../lib/activity.js'
import { newId, round2, today } from '../lib/util.js'
import { nextDue, pd } from '../lib/recur.js'

// ---------------- Budgets ----------------
export const budgets = Router()
const budgetBody = z.object({ scope: idStr, label: text(80).min(1), periodType: z.enum(['month', 'week', 'custom']), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), from: dateStr.optional(), to: dateStr.optional(), limit: amount }).superRefine((b, c) => {
  if (b.periodType === 'month' && !b.month) c.addIssue({ code: 'custom', message: 'মাস নির্বাচন করুন', path: ['month'] })
  if (b.periodType !== 'month' && (!b.from || !b.to || b.from > b.to)) c.addIssue({ code: 'custom', message: 'সঠিক তারিখ সীমা দিন', path: ['from'] })
})
budgets.get('/', wrap(async (req, res) => {
  const list = await col('budgets').find({ userId: req.user.uid }).sort({ createdAt: -1 }).toArray()
  const items = await Promise.all(list.map(async (b) => { const spent = await budgetSpent(req.user.uid, b); return { ...b, ...budgetRange(b), spent, remaining: round2(b.limit - spent), pct: b.limit ? Math.round((spent / b.limit) * 100) : 0 } }))
  res.json({ items })
}))
budgets.put('/', validate({ body: budgetBody }), wrap(async (req, res) => {
  const b = req.body
  const key = b.periodType === 'month' ? b.month : `${b.from}_${b.to}`
  const _id = `${req.user.uid}_${b.scope}_${b.periodType}_${key}`
  const item = await col('budgets').findOneAndUpdate({ _id }, { $set: { userId: req.user.uid, ...b, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true, returnDocument: 'after' })
  res.json({ item })
}))
budgets.delete('/:id', wrap(async (req, res) => { await col('budgets').deleteOne({ _id: req.params.id, userId: req.user.uid }); res.json({ ok: true }) }))

// ---------------- Savings goals (internal allocation: never income/expense) ----------------
export const goals = Router()
const saved = (g) => round2((g.entries || []).reduce((s, e) => s + e.amount, 0))
const gview = (g) => { const s = saved(g); return { ...g, saved: s, remaining: round2(Math.max(0, g.targetAmount - s)), pct: g.targetAmount ? Math.min(100, Math.round((s / g.targetAmount) * 100)) : 0 } }
goals.get('/', wrap(async (req, res) => {
  const items = (await col('goals').find({ userId: req.user.uid }).sort({ createdAt: -1 }).toArray()).map(gview)
  res.json({ items, totalSaved: round2(items.filter((g) => g.status !== 'archived').reduce((s, g) => s + g.saved, 0)) })
}))
goals.post('/', validate({ body: z.object({ clientId: clientId.optional(), name: text(80).min(1, 'লক্ষ্যের নাম দিন'), targetAmount: amount, targetDate: dateStr.or(z.literal('')).optional() }) }), wrap(async (req, res) => {
  const doc = { _id: req.body.clientId || newId('SAV'), userId: req.user.uid, name: req.body.name, targetAmount: req.body.targetAmount, targetDate: req.body.targetDate || '', status: 'active', entries: [], createdAt: new Date(), updatedAt: new Date() }
  await col('goals').insertOne(doc)
  res.status(201).json({ item: gview(doc) })
}))
goals.post('/:id/entries', validate({ body: z.object({ kind: z.enum(['deposit', 'withdraw']), amount, date: dateStr.default(today()), note: text(100).optional() }) }), wrap(async (req, res) => {
  const userId = req.user.uid
  const g = await col('goals').findOne({ _id: req.params.id, userId })
  if (!g) throw notFound()
  const cur = saved(g)
  const delta = req.body.kind === 'deposit' ? req.body.amount : -req.body.amount
  if (cur + delta < -0.001) throw unprocessable('সঞ্চয়ের চেয়ে বেশি তোলা যাবে না।', 'INSUFFICIENT_SAVINGS')
  const status = round2(cur + delta) >= g.targetAmount ? 'completed' : 'active'
  const item = await col('goals').findOneAndUpdate({ _id: g._id, userId }, { $push: { entries: { id: newId('SE'), amount: delta, date: req.body.date, note: req.body.note || '' } }, $set: { status, updatedAt: new Date() } }, { returnDocument: 'after' })
  if (status === 'completed' && g.status !== 'completed') await notify(userId, { type: 'savings_goal', key: `SG-${g._id}`, title: 'সঞ্চয় লক্ষ্য পূরণ!', message: `"${g.name}" লক্ষ্য সম্পূর্ণ হয়েছে।`, link: '/personal?tab=plan' })
  res.json({ item: gview(item) })
}))
goals.post('/:id/archive', wrap(async (req, res) => { await col('goals').updateOne({ _id: req.params.id, userId: req.user.uid }, { $set: { status: 'archived' } }); res.json({ ok: true }) }))

// ---------------- Recurring (due detection on app open; user confirms; duplicate-safe) ----------------
export const recurring = Router()
const recBody = z.object({ type: z.enum(['income', 'expense']), amount, accountId: idStr, categoryId: idStr, categoryName: text(60).min(1), description: text(120).min(1, 'বিবরণ দিন'), frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly', 'custom']), intervalDays: z.coerce.number().int().min(1).max(365).optional(), nextDueDate: dateStr })
recurring.get('/', wrap(async (req, res) => {
  const items = await col('recurring').find({ userId: req.user.uid }).sort({ nextDueDate: 1 }).toArray()
  const t = today()
  res.json({ items: items.map((x) => ({ ...x, due: x.active && x.nextDueDate <= t })) })
}))
recurring.post('/', validate({ body: recBody }), wrap(async (req, res) => {
  const b = req.body
  const doc = { _id: newId('REC'), userId: req.user.uid, ...b, intervalDays: b.intervalDays || 1, anchorDay: pd(b.nextDueDate).getDate(), active: true, createdAt: new Date(), updatedAt: new Date() }
  await col('recurring').insertOne(doc)
  res.status(201).json({ item: doc })
}))
recurring.patch('/:id', validate({ body: recBody.partial().extend({ active: z.boolean().optional() }).strict() }), wrap(async (req, res) => {
  const set = { ...req.body, updatedAt: new Date() }
  if (req.body.nextDueDate) set.anchorDay = pd(req.body.nextDueDate).getDate()
  const item = await col('recurring').findOneAndUpdate({ _id: req.params.id, userId: req.user.uid }, { $set: set }, { returnDocument: 'after' })
  if (!item) throw notFound()
  res.json({ item })
}))
recurring.delete('/:id', wrap(async (req, res) => { await col('recurring').deleteOne({ _id: req.params.id, userId: req.user.uid }); res.json({ ok: true }) }))
recurring.post('/:id/confirm', wrap(async (req, res) => {
  const userId = req.user.uid
  const x = await col('recurring').findOne({ _id: req.params.id, userId })
  if (!x) throw notFound()
  const acc = await col('accounts').findOne({ _id: x.accountId, userId, isArchived: { $ne: true } })
  const accountId = acc ? acc._id : `ACC-${userId}-cash`
  if (!acc) await ensureDefaultAccount(userId)
  const _id = `REC-${x._id}-${x.nextDueDate}` // one transaction per due date, ever
  const now = new Date()
  try { await col('transactions').insertOne({ _id, userId, type: x.type, amount: x.amount, accountId, toAccountId: null, categoryId: x.categoryId, categoryName: x.categoryName, description: `${x.description} (নিয়মিত)`, note: '', date: x.nextDueDate, time: '00:00', paymentMethod: 'Cash', reference: '', receiptUrl: '', status: 'active', history: [], recurringId: x._id, createdAt: now, updatedAt: now }) } catch (e) { if (e?.code !== 11000) throw e }
  const item = await col('recurring').findOneAndUpdate({ _id: x._id, userId, nextDueDate: x.nextDueDate }, { $set: { nextDueDate: nextDue(x.nextDueDate, x.frequency, x.anchorDay, x.intervalDays), lastPostedDate: x.nextDueDate, updatedAt: now } }, { returnDocument: 'after' })
  res.json({ item: item || x })
}))
recurring.post('/:id/skip', wrap(async (req, res) => {
  const x = await col('recurring').findOne({ _id: req.params.id, userId: req.user.uid })
  if (!x) throw notFound()
  const item = await col('recurring').findOneAndUpdate({ _id: x._id, nextDueDate: x.nextDueDate }, { $set: { nextDueDate: nextDue(x.nextDueDate, x.frequency, x.anchorDay, x.intervalDays), updatedAt: new Date() } }, { returnDocument: 'after' })
  res.json({ item: item || x })
}))
=======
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
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
