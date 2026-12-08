import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import {
  cleanString,
  currentTimeStr,
  escapeRegex,
  parsePositiveAmount,
  todayIsoDate,
  toObjectId,
} from '../middleware/validate.js';
import { logActivity } from '../lib/activity.js';

const router = Router();
router.use(requireAuth);

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function computeLedgerStats(db, uid, ledgerId) {
  const txs = await db
    .collection('hisabKitabTransactions')
    .find({ userId: uid, ledgerId })
    .sort({ transactionDate: -1, transactionTime: -1, createdAt: -1 })
    .toArray();

  let totalGiven = 0;
  let totalReceived = 0;
  for (const t of txs) {
    if (t.type === 'given') totalGiven += Number(t.amount) || 0;
    else if (t.type === 'received') totalReceived += Number(t.amount) || 0;
  }
  totalGiven = round2(totalGiven);
  totalReceived = round2(totalReceived);

  return {
    totalGiven,
    totalReceived,
    netDifference: round2(totalGiven - totalReceived),
    transactionCount: txs.length,
    lastTransactionDate: txs[0]?.transactionDate || null,
  };
}

// List all ledgers for authenticated user
router.get('/ledgers', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const { search, category, archived = 'false', sort = 'newest' } = req.query;

    const query = {
      userId: uid,
      isArchived: archived === 'true',
    };
    if (category) query.category = String(category);
    if (search) {
      const rx = escapeRegex(String(search).trim());
      query.$or = [
        { name: { $regex: rx, $options: 'i' } },
        { phone: { $regex: rx, $options: 'i' } },
        { address: { $regex: rx, $options: 'i' } },
      ];
    }

    const ledgers = await db.collection('hisabKitabLedgers').find(query).toArray();

    // Aggregate stats per ledger independently
    const agg = await db
      .collection('hisabKitabTransactions')
      .aggregate([
        { $match: { userId: uid } },
        {
          $group: {
            _id: '$ledgerId',
            totalGiven: {
              $sum: { $cond: [{ $eq: ['$type', 'given'] }, '$amount', 0] },
            },
            totalReceived: {
              $sum: { $cond: [{ $eq: ['$type', 'received'] }, '$amount', 0] },
            },
            transactionCount: { $sum: 1 },
            lastTransactionDate: { $max: '$transactionDate' },
          },
        },
      ])
      .toArray();

    const statsMap = new Map(agg.map((a) => [String(a._id), a]));

    let enriched = ledgers.map((l) => {
      const st = statsMap.get(l._id.toString()) || {
        totalGiven: 0,
        totalReceived: 0,
        transactionCount: 0,
        lastTransactionDate: null,
      };
      const totalGiven = round2(st.totalGiven);
      const totalReceived = round2(st.totalReceived);
      return {
        ...l,
        totalGiven,
        totalReceived,
        netDifference: round2(totalGiven - totalReceived),
        transactionCount: st.transactionCount,
        lastTransactionDate: st.lastTransactionDate,
      };
    });

    if (sort === 'oldest') {
      enriched.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    } else if (sort === 'highest') {
      enriched.sort((a, b) => b.totalGiven + b.totalReceived - (a.totalGiven + a.totalReceived));
    } else {
      enriched.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    }

    res.json({ ok: true, ledgers: enriched });
  } catch (err) {
    next(err);
  }
});

// Create new isolated ledger
router.post('/ledgers', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const name = cleanString(req.body.name, 100);
    if (!name) {
      return res.status(400).json({ ok: false, message: 'হিসাবের নাম লিখুন।' });
    }

    const now = new Date();
    const doc = {
      userId: uid,
      name,
      category: cleanString(req.body.category || 'ব্যক্তি', 60),
      phone: cleanString(req.body.phone, 30),
      address: cleanString(req.body.address, 200),
      notes: cleanString(req.body.notes, 1000),
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('hisabKitabLedgers').insertOne(doc);

    await logActivity({
      userId: uid,
      category: 'kitab',
      action: 'ledger_created',
      title: `হিসাব কিতাব তৈরি: ${name}`,
    });

    res.status(201).json({
      ok: true,
      ledger: {
        _id: result.insertedId,
        ...doc,
        totalGiven: 0,
        totalReceived: 0,
        netDifference: 0,
        transactionCount: 0,
        lastTransactionDate: null,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Individual ledger details + filtered transactions
router.get('/ledgers/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const ledgerId = toObjectId(req.params.id, 'হিসাব ID');

    const ledger = await db.collection('hisabKitabLedgers').findOne({ _id: ledgerId, userId: uid });
    if (!ledger) {
      return res.status(404).json({ ok: false, message: 'হিসাবটি খুঁজে পাওয়া যায়নি।' });
    }

    const { type, search, from, to, sort = 'newest' } = req.query;
    const txQuery = { userId: uid, ledgerId };

    if (type && ['given', 'received'].includes(String(type))) {
      txQuery.type = String(type);
    }
    if (from || to) {
      txQuery.transactionDate = {};
      if (from) txQuery.transactionDate.$gte = String(from);
      if (to) txQuery.transactionDate.$lte = String(to);
    }
    if (search) {
      const rx = escapeRegex(String(search).trim());
      txQuery.$or = [
        { purpose: { $regex: rx, $options: 'i' } },
        { notes: { $regex: rx, $options: 'i' } },
      ];
    }

    const sortSpec =
      sort === 'oldest'
        ? { transactionDate: 1, transactionTime: 1, createdAt: 1 }
        : { transactionDate: -1, transactionTime: -1, createdAt: -1 };

    const [stats, transactions] = await Promise.all([
      computeLedgerStats(db, uid, ledgerId),
      db.collection('hisabKitabTransactions').find(txQuery).sort(sortSpec).toArray(),
    ]);

    res.json({
      ok: true,
      ledger: { ...ledger, ...stats },
      transactions,
    });
  } catch (err) {
    next(err);
  }
});

// Edit or archive/restore ledger
router.patch('/ledgers/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const ledgerId = toObjectId(req.params.id, 'হিসাব ID');

    const existing = await db.collection('hisabKitabLedgers').findOne({ _id: ledgerId, userId: uid });
    if (!existing) {
      return res.status(404).json({ ok: false, message: 'হিসাবটি খুঁজে পাওয়া যায়নি।' });
    }

    const updates = { updatedAt: new Date() };
    if (req.body.name !== undefined) {
      const name = cleanString(req.body.name, 100);
      if (!name) return res.status(400).json({ ok: false, message: 'হিসাবের নাম খালি রাখা যাবে না।' });
      updates.name = name;
    }
    if (req.body.category !== undefined) updates.category = cleanString(req.body.category, 60);
    if (req.body.phone !== undefined) updates.phone = cleanString(req.body.phone, 30);
    if (req.body.address !== undefined) updates.address = cleanString(req.body.address, 200);
    if (req.body.notes !== undefined) updates.notes = cleanString(req.body.notes, 1000);
    if (req.body.isArchived !== undefined) updates.isArchived = Boolean(req.body.isArchived);

    await db.collection('hisabKitabLedgers').updateOne({ _id: ledgerId, userId: uid }, { $set: updates });
    const updated = await db.collection('hisabKitabLedgers').findOne({ _id: ledgerId });
    const stats = await computeLedgerStats(db, uid, ledgerId);

    res.json({ ok: true, ledger: { ...updated, ...stats } });
  } catch (err) {
    next(err);
  }
});

// Delete ledger and its own transactions only
router.delete('/ledgers/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const ledgerId = toObjectId(req.params.id, 'হিসাব ID');

    const existing = await db.collection('hisabKitabLedgers').findOne({ _id: ledgerId, userId: uid });
    if (!existing) {
      return res.status(404).json({ ok: false, message: 'হিসাবটি খুঁজে পাওয়া যায়নি।' });
    }

    await Promise.all([
      db.collection('hisabKitabTransactions').deleteMany({ userId: uid, ledgerId }),
      db.collection('hisabKitabLedgers').deleteOne({ _id: ledgerId, userId: uid }),
    ]);

    await logActivity({
      userId: uid,
      category: 'kitab',
      action: 'ledger_deleted',
      title: `হিসাব কিতাব মুছে ফেলা হয়েছে: ${existing.name}`,
    });

    res.json({ ok: true, message: 'হিসাব এবং এর সব লেনদেন মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

// Add transaction to a specific ledger (NEVER touches Amar Hisab or Group Hisab)
router.post('/ledgers/:id/transactions', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const ledgerId = toObjectId(req.params.id, 'হিসাব ID');

    const ledger = await db.collection('hisabKitabLedgers').findOne({ _id: ledgerId, userId: uid });
    if (!ledger) {
      return res.status(404).json({ ok: false, message: 'হিসাবটি খুঁজে পাওয়া যায়নি।' });
    }

    const type = String(req.body.type || '').trim(); // 'given' (টাকা দিয়েছি) | 'received' (টাকা পেয়েছি)
    if (!['given', 'received'].includes(type)) {
      return res.status(400).json({ ok: false, message: 'লেনদেনের ধরন (given বা received) নির্বাচন করুন।' });
    }

    const amount = parsePositiveAmount(req.body.amount, 'টাকার পরিমাণ');
    const now = new Date();

    const doc = {
      userId: uid,
      ledgerId,
      type,
      amount,
      purpose: cleanString(req.body.purpose, 200),
      transactionDate: cleanString(req.body.transactionDate || todayIsoDate(), 20),
      transactionTime: cleanString(req.body.transactionTime || currentTimeStr(), 20),
      notes: cleanString(req.body.notes, 1000),
      attachmentUrl: cleanString(req.body.attachmentUrl, 1000),
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('hisabKitabTransactions').insertOne(doc);
    await db.collection('hisabKitabLedgers').updateOne({ _id: ledgerId }, { $set: { updatedAt: now } });

    const stats = await computeLedgerStats(db, uid, ledgerId);
    res.status(201).json({
      ok: true,
      transaction: { _id: result.insertedId, ...doc },
      stats,
    });
  } catch (err) {
    next(err);
  }
});

// Edit ledger transaction
router.patch('/transactions/:txId', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const txId = toObjectId(req.params.txId, 'লেনদেন ID');

    const existing = await db.collection('hisabKitabTransactions').findOne({ _id: txId, userId: uid });
    if (!existing) {
      return res.status(404).json({ ok: false, message: 'লেনদেনটি খুঁজে পাওয়া যায়নি।' });
    }

    const updates = { updatedAt: new Date() };
    if (req.body.type !== undefined) {
      if (!['given', 'received'].includes(String(req.body.type))) {
        return res.status(400).json({ ok: false, message: 'লেনদেনের ধরন সঠিক নয়।' });
      }
      updates.type = String(req.body.type);
    }
    if (req.body.amount !== undefined) {
      updates.amount = parsePositiveAmount(req.body.amount, 'টাকার পরিমাণ');
    }
    if (req.body.purpose !== undefined) updates.purpose = cleanString(req.body.purpose, 200);
    if (req.body.transactionDate !== undefined) {
      updates.transactionDate = cleanString(req.body.transactionDate, 20);
    }
    if (req.body.transactionTime !== undefined) {
      updates.transactionTime = cleanString(req.body.transactionTime, 20);
    }
    if (req.body.notes !== undefined) updates.notes = cleanString(req.body.notes, 1000);
    if (req.body.attachmentUrl !== undefined) {
      updates.attachmentUrl = cleanString(req.body.attachmentUrl, 1000);
    }

    await db.collection('hisabKitabTransactions').updateOne({ _id: txId, userId: uid }, { $set: updates });
    await db
      .collection('hisabKitabLedgers')
      .updateOne({ _id: existing.ledgerId }, { $set: { updatedAt: new Date() } });

    const [updated, stats] = await Promise.all([
      db.collection('hisabKitabTransactions').findOne({ _id: txId }),
      computeLedgerStats(db, uid, existing.ledgerId),
    ]);

    res.json({ ok: true, transaction: updated, stats });
  } catch (err) {
    next(err);
  }
});

// Delete ledger transaction
router.delete('/transactions/:txId', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const txId = toObjectId(req.params.txId, 'লেনদেন ID');

    const existing = await db.collection('hisabKitabTransactions').findOne({ _id: txId, userId: uid });
    if (!existing) {
      return res.status(404).json({ ok: false, message: 'লেনদেনটি খুঁজে পাওয়া যায়নি।' });
    }

    await db.collection('hisabKitabTransactions').deleteOne({ _id: txId, userId: uid });
    const stats = await computeLedgerStats(db, uid, existing.ledgerId);

    res.json({ ok: true, message: 'লেনদেন মুছে ফেলা হয়েছে।', stats });
  } catch (err) {
    next(err);
  }
});

// Ledger daily/monthly/yearly report
router.get('/ledgers/:id/report', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const ledgerId = toObjectId(req.params.id, 'হিসাব ID');

    const ledger = await db.collection('hisabKitabLedgers').findOne({ _id: ledgerId, userId: uid });
    if (!ledger) {
      return res.status(404).json({ ok: false, message: 'হিসাবটি খুঁজে পাওয়া যায়নি।' });
    }

    const query = { userId: uid, ledgerId };
    if (req.query.from || req.query.to) {
      query.transactionDate = {};
      if (req.query.from) query.transactionDate.$gte = String(req.query.from);
      if (req.query.to) query.transactionDate.$lte = String(req.query.to);
    }

    const txs = await db.collection('hisabKitabTransactions').find(query).toArray();

    const byDay = {};
    const byMonth = {};
    const byYear = {};

    for (const t of txs) {
      const d = String(t.transactionDate || '');
      const m = d.slice(0, 7);
      const y = d.slice(0, 4);

      for (const [bucket, key] of [
        [byDay, d],
        [byMonth, m],
        [byYear, y],
      ]) {
        if (!key) continue;
        if (!bucket[key]) bucket[key] = { period: key, given: 0, received: 0, count: 0 };
        if (t.type === 'given') bucket[key].given = round2(bucket[key].given + t.amount);
        else bucket[key].received = round2(bucket[key].received + t.amount);
        bucket[key].count += 1;
      }
    }

    const stats = await computeLedgerStats(db, uid, ledgerId);

    res.json({
      ok: true,
      ledger,
      stats,
      daily: Object.values(byDay).sort((a, b) => b.period.localeCompare(a.period)),
      monthly: Object.values(byMonth).sort((a, b) => b.period.localeCompare(a.period)),
      yearly: Object.values(byYear).sort((a, b) => b.period.localeCompare(a.period)),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
