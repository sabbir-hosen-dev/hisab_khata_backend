<<<<<<< HEAD
import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, notFound, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { accountBalances } from '../lib/personal.js'
import { amount, clientId, dateStr, idStr, money0, text, timeStr } from '../lib/schemas.js'
import { newId, round2, today } from '../lib/util.js'

const r = Router()
const TYPES = ['cash', 'bank', 'bkash', 'nagad', 'rocket', 'wallet', 'custom']
const base = z.object({ name: text(60).min(1, 'অ্যাকাউন্টের নাম দিন'), type: z.enum(TYPES), typeLabel: text(40).optional(), openingBalance: money0.optional() })

r.get('/', wrap(async (req, res) => {
  const list = await col('accounts').find({ userId: req.user.uid }).sort({ createdAt: 1 }).toArray()
  const items = await accountBalances(req.user.uid, list)
  res.json({ items, totalBalance: round2(items.filter((a) => !a.isArchived).reduce((s, a) => s + a.currentBalance, 0)) })
}))
r.post('/', validate({ body: base }), wrap(async (req, res) => {
  const doc = { _id: newId('ACC'), userId: req.user.uid, ...req.body, typeLabel: req.body.type === 'custom' ? req.body.typeLabel || '' : '', openingBalance: req.body.openingBalance || 0, isArchived: false, isDefault: false, createdAt: new Date(), updatedAt: new Date() }
  await col('accounts').insertOne(doc)
  res.status(201).json({ item: doc })
}))
// NOTE: static routes (/transfer) are declared before '/:id' routes.
r.post('/transfer', validate({ body: z.object({ clientId: clientId.optional(), fromAccountId: idStr, toAccountId: idStr, amount, date: dateStr.default(today()), time: timeStr.default('00:00'), note: text(200).optional() }) }), wrap(async (req, res) => {
  const b = req.body
  if (b.fromAccountId === b.toAccountId) throw unprocessable('একই অ্যাকাউন্টে ট্রান্সফার করা যাবে না।')
  const accs = await col('accounts').find({ _id: { $in: [b.fromAccountId, b.toAccountId] }, userId: req.user.uid, isArchived: { $ne: true } }).toArray()
  if (accs.length !== 2) throw unprocessable('অ্যাকাউন্ট পাওয়া যায়নি।')
  const name = (id) => accs.find((a) => a._id === id).name
  const doc = { _id: b.clientId || newId('TRF'), userId: req.user.uid, type: 'transfer', amount: b.amount, accountId: b.fromAccountId, toAccountId: b.toAccountId, categoryId: 'transfer', categoryName: 'ট্রান্সফার', description: `${name(b.fromAccountId)} → ${name(b.toAccountId)}`, note: b.note || '', date: b.date, time: b.time, paymentMethod: 'Transfer', reference: '', receiptUrl: '', status: 'active', history: [], createdAt: new Date(), updatedAt: new Date() }
  await col('transactions').insertOne(doc)
  res.status(201).json({ item: doc })
}))
r.patch('/:id', validate({ body: base.partial().strict() }), wrap(async (req, res) => {
  const item = await col('accounts').findOneAndUpdate({ _id: req.params.id, userId: req.user.uid }, { $set: { ...req.body, updatedAt: new Date() } }, { returnDocument: 'after' })
  if (!item) throw notFound()
  res.json({ item })
}))
for (const [path, flag] of [['archive', true], ['restore', false]]) {
  r.post(`/:id/${path}`, wrap(async (req, res) => {
    const acc = await col('accounts').findOne({ _id: req.params.id, userId: req.user.uid })
    if (!acc) throw notFound()
    if (flag && acc.isDefault) throw unprocessable('ডিফল্ট অ্যাকাউন্ট আর্কাইভ করা যাবে না।')
    await col('accounts').updateOne({ _id: acc._id }, { $set: { isArchived: flag, updatedAt: new Date() } })
    res.json({ ok: true })
  }))
}
export default r
=======
import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import {
  cleanString,
  currentTimeStr,
  parseNonNegativeAmount,
  parsePositiveAmount,
  todayIsoDate,
  toObjectId,
} from '../middleware/validate.js';
import { logActivity } from '../lib/activity.js';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const includeArchived = req.query.includeArchived === 'true';

    const query = { userId: uid };
    if (!includeArchived) query.isArchived = { $ne: true };

    const accounts = await db.collection('accounts').find(query).sort({ createdAt: 1 }).toArray();

    // Compute per-account totalIncome and totalExpense from active personal transactions
    const agg = await db
      .collection('transactions')
      .aggregate([
        { $match: { userId: uid, deletedAt: null, type: { $in: ['income', 'expense'] } } },
        {
          $group: {
            _id: { accountId: '$accountId', type: '$type' },
            total: { $sum: '$amount' },
          },
        },
      ])
      .toArray();

    const statsMap = new Map();
    for (const row of agg) {
      const key = String(row._id.accountId || '');
      if (!statsMap.has(key)) statsMap.set(key, { totalIncome: 0, totalExpense: 0 });
      if (row._id.type === 'income') statsMap.get(key).totalIncome = row.total;
      if (row._id.type === 'expense') statsMap.get(key).totalExpense = row.total;
    }

    const enriched = accounts.map((acc) => {
      const st = statsMap.get(acc._id.toString()) || { totalIncome: 0, totalExpense: 0 };
      return {
        ...acc,
        totalIncome: Math.round(st.totalIncome * 100) / 100,
        totalExpense: Math.round(st.totalExpense * 100) / 100,
      };
    });

    const totalBalance = enriched
      .filter((a) => !a.isArchived)
      .reduce((sum, a) => sum + (Number(a.currentBalance) || 0), 0);

    res.json({
      ok: true,
      totalBalance: Math.round(totalBalance * 100) / 100,
      accounts: enriched,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const name = cleanString(req.body.name, 80);
    if (!name) {
      return res.status(400).json({ ok: false, message: 'অ্যাকাউন্টের নাম লিখুন।' });
    }

    const openingBalance = parseNonNegativeAmount(req.body.openingBalance ?? 0, 'প্রারম্ভিক ব্যালেন্স');
    const now = new Date();

    const doc = {
      userId: uid,
      name,
      type: cleanString(req.body.type || 'cash', 40),
      openingBalance,
      currentBalance: openingBalance,
      currency: cleanString(req.body.currency || 'BDT', 10),
      icon: cleanString(req.body.icon || 'wallet', 40),
      color: cleanString(req.body.color || '#16a34a', 20),
      isDefault: Boolean(req.body.isDefault),
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('accounts').insertOne(doc);
    await logActivity({
      userId: uid,
      category: 'accounts',
      action: 'account_created',
      title: `নতুন অ্যাকাউন্ট তৈরি: ${name}`,
    });

    res.status(201).json({ ok: true, account: { _id: result.insertedId, ...doc } });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'অ্যাকাউন্ট ID');

    const existing = await db.collection('accounts').findOne({ _id, userId: uid });
    if (!existing) {
      return res.status(404).json({ ok: false, message: 'অ্যাকাউন্ট পাওয়া যায়নি।' });
    }

    const updates = { updatedAt: new Date() };
    if (req.body.name !== undefined) {
      const name = cleanString(req.body.name, 80);
      if (!name) return res.status(400).json({ ok: false, message: 'অ্যাকাউন্টের নাম খালি রাখা যাবে না।' });
      updates.name = name;
    }
    if (req.body.type !== undefined) updates.type = cleanString(req.body.type, 40);
    if (req.body.icon !== undefined) updates.icon = cleanString(req.body.icon, 40);
    if (req.body.color !== undefined) updates.color = cleanString(req.body.color, 20);
    if (req.body.isArchived !== undefined) updates.isArchived = Boolean(req.body.isArchived);

    await db.collection('accounts').updateOne({ _id, userId: uid }, { $set: updates });
    const updated = await db.collection('accounts').findOne({ _id });
    res.json({ ok: true, account: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'অ্যাকাউন্ট ID');

    const existing = await db.collection('accounts').findOne({ _id, userId: uid });
    if (!existing) {
      return res.status(404).json({ ok: false, message: 'অ্যাকাউন্ট পাওয়া যায়নি।' });
    }

    const txCount = await db.collection('transactions').countDocuments({
      userId: uid,
      accountId: _id,
      deletedAt: null,
    });

    if (txCount > 0) {
      // Archive instead of hard-deleting to preserve accounting integrity
      await db.collection('accounts').updateOne(
        { _id, userId: uid },
        { $set: { isArchived: true, updatedAt: new Date() } }
      );
      return res.json({
        ok: true,
        archived: true,
        message: 'লেনদেন থাকায় অ্যাকাউন্টটি আর্কাইভ করা হয়েছে।',
      });
    }

    await db.collection('accounts').deleteOne({ _id, userId: uid });
    res.json({ ok: true, message: 'অ্যাকাউন্ট মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

// Internal Account Transfer (Does NOT count as income or expense)
router.post('/transfer', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const fromId = toObjectId(req.body.fromAccountId, 'প্রেরক অ্যাকাউন্ট');
    const toId = toObjectId(req.body.toAccountId, 'প্রাপক অ্যাকাউন্ট');

    if (fromId.equals(toId)) {
      return res.status(400).json({ ok: false, message: 'একই অ্যাকাউন্টে ট্রান্সফার করা যাবে না।' });
    }

    const amount = parsePositiveAmount(req.body.amount, 'ট্রান্সফারের পরিমাণ');

    const [fromAcc, toAcc] = await Promise.all([
      db.collection('accounts').findOne({ _id: fromId, userId: uid }),
      db.collection('accounts').findOne({ _id: toId, userId: uid }),
    ]);

    if (!fromAcc || !toAcc) {
      return res.status(404).json({ ok: false, message: 'অ্যাকাউন্ট খুঁজে পাওয়া যায়নি।' });
    }

    const now = new Date();
    const date = cleanString(req.body.date || todayIsoDate(), 20);
    const time = cleanString(req.body.time || currentTimeStr(), 20);
    const note = cleanString(req.body.note, 500);

    await Promise.all([
      db.collection('accounts').updateOne(
        { _id: fromId, userId: uid },
        { $inc: { currentBalance: -amount }, $set: { updatedAt: now } }
      ),
      db.collection('accounts').updateOne(
        { _id: toId, userId: uid },
        { $inc: { currentBalance: amount }, $set: { updatedAt: now } }
      ),
    ]);

    const transferRecord = {
      userId: uid,
      type: 'transfer',
      amount,
      category: 'অ্যাকাউন্ট ট্রান্সফার',
      accountId: fromId,
      toAccountId: toId,
      fromAccountName: fromAcc.name,
      toAccountName: toAcc.name,
      date,
      time,
      description: `${fromAcc.name} → ${toAcc.name}`,
      note,
      paymentMethod: 'Transfer',
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const inserted = await db.collection('transactions').insertOne(transferRecord);

    await logActivity({
      userId: uid,
      category: 'accounts',
      action: 'account_transfer',
      title: `${fromAcc.name} থেকে ${toAcc.name}-এ ৳${amount} ট্রান্সফার`,
    });

    res.status(201).json({
      ok: true,
      transfer: { _id: inserted.insertedId, ...transferRecord },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
