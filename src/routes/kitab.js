<<<<<<< HEAD
import { Router } from 'express'
import { z } from 'zod'
import { col, withTx } from '../config/db.js'
import { wrap, notFound, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { amount, clientId, dateStr, httpsUrl, pageQuery, text, timeStr } from '../lib/schemas.js'
import { escapeRegex, newId, pageParams, round2 } from '../lib/util.js'

// হিসাব কিতাব: independent per-person/shop record keeping. Never touches personal accounts or group wallets,
// and totals are NEVER combined across ledgers.
const r = Router()
const ledgerBody = z.object({ name: text(80).min(1, 'হিসাবের নাম দিন'), category: text(40).min(1), categoryId: text(60).optional(), phone: text(20).regex(/^[0-9+\-\s]*$/, 'ফোন নম্বর সঠিক নয়').optional(), address: text(200).optional(), notes: text(500).optional() })
const txBody = z.object({ clientId: clientId.optional(), type: z.enum(['given', 'received']), amount, purpose: text(200).min(1, 'কারণ লিখুন'), transactionDate: dateStr, transactionTime: timeStr, notes: text(500).optional(), attachmentUrl: httpsUrl.optional() })
const SORT = { new: { transactionDate: -1, transactionTime: -1, createdAt: -1 }, old: { transactionDate: 1, transactionTime: 1, createdAt: 1 }, high: { amount: -1 }, low: { amount: 1 } }

const ownLedger = async (userId, id) => { const l = await col('kitabLedgers').findOne({ _id: id, userId }); if (!l) throw notFound('হিসাব পাওয়া যায়নি।'); return l }
const totalsFor = (rows) => { const g = rows.find((x) => x._id.t === 'given')?.sum || 0; const rc = rows.find((x) => x._id.t === 'received')?.sum || 0; return { given: round2(g), received: round2(rc), net: round2(g - rc) } }

r.get('/overview', wrap(async (req, res) => {
  const userId = req.user.uid
  const [ledgers, stats, recent] = await Promise.all([
    col('kitabLedgers').find({ userId, isArchived: { $ne: true } }).toArray(),
    col('kitabTransactions').aggregate([{ $match: { userId } }, { $group: { _id: { l: '$ledgerId', t: '$type' }, sum: { $sum: '$amount' }, n: { $sum: 1 }, last: { $max: '$transactionDate' } } }]).toArray(),
    col('kitabTransactions').find({ userId }).sort({ transactionDate: -1, transactionTime: -1 }).limit(5).toArray(),
  ])
  const names = Object.fromEntries(ledgers.map((l) => [l._id, l.name]))
  const per = ledgers.map((l) => { const rows = stats.filter((s) => s._id.l === l._id); return { _id: l._id, name: l.name, category: l.category, ...totalsFor(rows.map((x) => ({ _id: { t: x._id.t }, sum: x.sum }))), count: rows.reduce((s, x) => s + x.n, 0), last: rows.map((x) => x.last).sort().pop() || '' } }).sort((a, b) => b.last.localeCompare(a.last)).slice(0, 5)
  res.json({ ledgerCount: ledgers.length, ledgers: per, recent: recent.map((t) => ({ ...t, ledgerName: names[t.ledgerId] || '' })) })
}))

r.get('/ledgers', validate({ query: z.object({ archived: z.enum(['true', 'false']).optional(), q: text(60).optional(), category: text(40).optional(), sort: z.enum(['newest', 'oldest', 'highest']).optional() }) }), wrap(async (req, res) => {
  const userId = req.user.uid
  const m = { userId, isArchived: req.query.archived === 'true' ? true : { $ne: true } }
  if (req.query.category) m.category = req.query.category
  if (req.query.q) m.name = new RegExp(escapeRegex(req.query.q), 'i')
  const [list, stats] = await Promise.all([
    col('kitabLedgers').find(m).toArray(),
    col('kitabTransactions').aggregate([{ $match: { userId } }, { $group: { _id: { l: '$ledgerId', t: '$type' }, sum: { $sum: '$amount' }, n: { $sum: 1 }, max: { $max: '$amount' }, last: { $max: '$transactionDate' } } }]).toArray(),
  ])
  const items = list.map((l) => {
    const rows = stats.filter((s) => s._id.l === l._id)
    return { ...l, ...totalsFor(rows.map((x) => ({ _id: { t: x._id.t }, sum: x.sum }))), count: rows.reduce((s, x) => s + x.n, 0), maxAmount: Math.max(0, ...rows.map((x) => x.max)), lastDate: rows.map((x) => x.last).sort().pop() || '' }
  })
  const sort = req.query.sort || 'newest'
  items.sort((a, b) => sort === 'highest' ? b.maxAmount - a.maxAmount : sort === 'oldest' ? new Date(a.createdAt) - new Date(b.createdAt) : (b.lastDate || '').localeCompare(a.lastDate || '') || new Date(b.createdAt) - new Date(a.createdAt))
  res.json({ items })
}))
r.post('/ledgers', validate({ body: ledgerBody.extend({ clientId: clientId.optional() }) }), wrap(async (req, res) => {
  const { clientId: cid, ...b } = req.body
  const doc = { _id: cid || newId('KL'), userId: req.user.uid, ...b, categoryId: b.categoryId || '', phone: b.phone || '', address: b.address || '', notes: b.notes || '', isArchived: false, createdAt: new Date(), updatedAt: new Date() }
  await col('kitabLedgers').insertOne(doc)
  res.status(201).json({ item: doc })
}))
r.get('/ledgers/:id', wrap(async (req, res) => {
  const l = await ownLedger(req.user.uid, req.params.id)
  const rows = await col('kitabTransactions').aggregate([{ $match: { userId: l.userId, ledgerId: l._id } }, { $group: { _id: { t: '$type' }, sum: { $sum: '$amount' }, n: { $sum: 1 }, last: { $max: '$transactionDate' } } }]).toArray()
  res.json({ item: { ...l, ...totalsFor(rows), count: rows.reduce((s, x) => s + x.n, 0), lastDate: rows.map((x) => x.last).sort().pop() || '' } })
}))
r.patch('/ledgers/:id', validate({ body: ledgerBody.partial().strict() }), wrap(async (req, res) => {
  const item = await col('kitabLedgers').findOneAndUpdate({ _id: req.params.id, userId: req.user.uid }, { $set: { ...req.body, updatedAt: new Date() } }, { returnDocument: 'after' })
  if (!item) throw notFound('হিসাব পাওয়া যায়নি।')
  res.json({ item })
}))
for (const [p, flag] of [['archive', true], ['restore', false]]) {
  r.post(`/ledgers/:id/${p}`, wrap(async (req, res) => {
    const u = await col('kitabLedgers').updateOne({ _id: req.params.id, userId: req.user.uid }, { $set: { isArchived: flag, updatedAt: new Date() } })
    if (!u.matchedCount) throw notFound('হিসাব পাওয়া যায়নি।')
    res.json({ ok: true })
  }))
}
// Deleting a ledger removes only that ledger and its own entries (atomic).
r.delete('/ledgers/:id', wrap(async (req, res) => {
  const l = await ownLedger(req.user.uid, req.params.id)
  await withTx(async (session) => { await col('kitabTransactions').deleteMany({ userId: l.userId, ledgerId: l._id }, { session }); await col('kitabLedgers').deleteOne({ _id: l._id, userId: l.userId }, { session }) })
  res.json({ ok: true })
}))

const listQ = z.object({ from: dateStr.optional(), to: dateStr.optional(), type: z.enum(['given', 'received']).optional(), q: text(60).optional(), sort: z.enum(['new', 'old', 'high', 'low']).optional(), ...pageQuery })
const txMatch = (userId, ledgerId, f) => ({ userId, ledgerId, ...(f.type ? { type: f.type } : {}), ...(f.from || f.to ? { transactionDate: { ...(f.from ? { $gte: f.from } : {}), ...(f.to ? { $lte: f.to } : {}) } } : {}), ...(f.q ? { $or: [{ purpose: new RegExp(escapeRegex(f.q), 'i') }, { notes: new RegExp(escapeRegex(f.q), 'i') }, ...(Number.isFinite(Number(f.q)) ? [{ amount: Number(f.q) }] : [])] } : {}) })
r.get('/ledgers/:id/transactions', validate({ query: listQ }), wrap(async (req, res) => {
  const l = await ownLedger(req.user.uid, req.params.id)
  const m = txMatch(l.userId, l._id, req.query)
  const { limit, skip } = pageParams(req.query)
  const [items, rows] = await Promise.all([
    col('kitabTransactions').find(m).sort(SORT[req.query.sort || 'new']).skip(skip).limit(limit).toArray(),
    col('kitabTransactions').aggregate([{ $match: m }, { $group: { _id: { t: '$type' }, sum: { $sum: '$amount' }, n: { $sum: 1 } } }]).toArray(),
  ])
  res.json({ items, total: rows.reduce((s, x) => s + x.n, 0), totals: totalsFor(rows) })
}))
r.post('/ledgers/:id/transactions', validate({ body: txBody }), wrap(async (req, res) => {
  const l = await ownLedger(req.user.uid, req.params.id)
  if (l.isArchived) throw unprocessable('আর্কাইভ করা হিসাবে নতুন লেনদেন যোগ করা যায় না।', 'ARCHIVED')
  const { clientId: cid, ...b } = req.body
  const doc = { _id: cid || newId('KT'), userId: l.userId, ledgerId: l._id, ...b, notes: b.notes || '', attachmentUrl: b.attachmentUrl || '', createdAt: new Date(), updatedAt: new Date() }
  await col('kitabTransactions').insertOne(doc)
  res.status(201).json({ item: doc })
}))
r.patch('/transactions/:tid', validate({ body: txBody.omit({ clientId: true }).partial().strict() }), wrap(async (req, res) => {
  const item = await col('kitabTransactions').findOneAndUpdate({ _id: req.params.tid, userId: req.user.uid }, { $set: { ...req.body, updatedAt: new Date() } }, { returnDocument: 'after' })
  if (!item) throw notFound()
  res.json({ item })
}))
r.delete('/transactions/:tid', wrap(async (req, res) => {
  const d = await col('kitabTransactions').deleteOne({ _id: req.params.tid, userId: req.user.uid })
  if (!d.deletedCount) throw notFound()
  res.json({ ok: true })
}))
r.get('/ledgers/:id/report', validate({ query: z.object({ from: dateStr.optional(), to: dateStr.optional(), group: z.enum(['day', 'month', 'year']).default('month') }) }), wrap(async (req, res) => {
  const l = await ownLedger(req.user.uid, req.params.id)
  const m = txMatch(l.userId, l._id, req.query)
  const len = { day: 10, month: 7, year: 4 }[req.query.group]
  const rows = await col('kitabTransactions').aggregate([{ $match: m }, { $group: { _id: { k: { $substrBytes: ['$transactionDate', 0, len] }, t: '$type' }, sum: { $sum: '$amount' }, n: { $sum: 1 } } }]).toArray()
  const map = {}
  rows.forEach((x) => { const s = (map[x._id.k] ||= { key: x._id.k, given: 0, received: 0, count: 0 }); s[x._id.t] = round2(x.sum); s.count += x.n })
  const series = Object.values(map).sort((a, b) => a.key.localeCompare(b.key)).map((s) => ({ ...s, net: round2(s.given - s.received) }))
  res.json({ ledger: { _id: l._id, name: l.name }, totals: totalsFor(await col('kitabTransactions').aggregate([{ $match: m }, { $group: { _id: { t: '$type' }, sum: { $sum: '$amount' } } }]).toArray()), series })
}))
export default r
=======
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
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
