<<<<<<< HEAD
import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, notFound, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { amount, clientId, dateStr, text } from '../lib/schemas.js'
import { newId, round2, today } from '../lib/util.js'

const r = Router()
const view = (d, paid) => { const remaining = round2(d.totalAmount - paid); return { ...d, paid: round2(paid), remaining, status: remaining <= 0 ? 'settled' : paid > 0 ? 'partial' : 'unpaid' } }
const body = z.object({ type: z.enum(['receivable', 'payable']), personName: text(80).min(1, 'ব্যক্তির নাম দিন'), phone: text(20).optional(), totalAmount: amount, issueDate: dateStr, dueDate: dateStr.or(z.literal('')).optional(), note: text(300).optional() })

r.get('/', wrap(async (req, res) => {
  const userId = req.user.uid
  const [debts, sums] = await Promise.all([
    col('debts').find({ userId }).sort({ issueDate: -1, createdAt: -1 }).toArray(),
    col('debtPayments').aggregate([{ $match: { userId } }, { $group: { _id: '$debtId', sum: { $sum: '$amount' } } }]).toArray(),
  ])
  const by = Object.fromEntries(sums.map((s) => [s._id, s.sum]))
  const items = debts.map((d) => view(d, by[d._id] || 0))
  const t = (type) => round2(items.filter((d) => d.type === type).reduce((s, d) => s + Math.max(0, d.remaining), 0))
  res.json({ items, totals: { receivable: t('receivable'), payable: t('payable') } })
}))
r.post('/', validate({ body: body.extend({ clientId: clientId.optional() }) }), wrap(async (req, res) => {
  const { clientId: cid, ...b } = req.body
  const doc = { _id: cid || newId('DBT'), userId: req.user.uid, ...b, phone: b.phone || '', dueDate: b.dueDate || '', note: b.note || '', createdAt: new Date(), updatedAt: new Date() }
  await col('debts').insertOne(doc)
  res.status(201).json({ item: view(doc, 0) })
}))
r.patch('/:id', validate({ body: z.object({ personName: text(80).min(1).optional(), phone: text(20).optional(), dueDate: dateStr.or(z.literal('')).optional(), note: text(300).optional() }).strict() }), wrap(async (req, res) => {
  const item = await col('debts').findOneAndUpdate({ _id: req.params.id, userId: req.user.uid }, { $set: { ...req.body, updatedAt: new Date() } }, { returnDocument: 'after' })
  if (!item) throw notFound()
  res.json({ item })
}))
r.get('/:id/payments', wrap(async (req, res) => res.json({ items: await col('debtPayments').find({ userId: req.user.uid, debtId: req.params.id }).sort({ date: -1, createdAt: -1 }).toArray() })))
r.post('/:id/payments', validate({ body: z.object({ clientId: clientId.optional(), amount, date: dateStr.default(today()), method: text(30).default('Cash'), note: text(200).optional() }) }), wrap(async (req, res) => {
  const userId = req.user.uid
  const debt = await col('debts').findOne({ _id: req.params.id, userId })
  if (!debt) throw notFound()
  const paid = (await col('debtPayments').aggregate([{ $match: { userId, debtId: debt._id } }, { $group: { _id: null, s: { $sum: '$amount' } } }]).toArray())[0]?.s || 0
  const remaining = round2(debt.totalAmount - paid)
  if (req.body.amount > remaining + 0.001) throw unprocessable(`বাকি টাকার (${remaining}) বেশি পরিশোধ করা যাবে না।`, 'OVERPAYMENT')
  const doc = { _id: req.body.clientId || newId('DPM'), userId, debtId: debt._id, amount: req.body.amount, date: req.body.date, method: req.body.method, note: req.body.note || '', createdAt: new Date() }
  await col('debtPayments').insertOne(doc)
  res.status(201).json({ item: doc })
}))
export default r
=======
import { ObjectId } from 'mongodb';
import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import {
  cleanString,
  currentTimeStr,
  parsePositiveAmount,
  todayIsoDate,
  toObjectId,
} from '../middleware/validate.js';
import { logActivity } from '../lib/activity.js';

const router = Router();
router.use(requireAuth);

function recalcDebt(entries = []) {
  let principal = 0;
  let settled = 0;
  for (const e of entries) {
    const amt = Number(e.amount) || 0;
    if (e.entryType === 'principal') principal += amt;
    else if (e.entryType === 'repayment') settled += amt;
  }
  principal = Math.round(principal * 100) / 100;
  settled = Math.round(settled * 100) / 100;
  const remaining = Math.max(0, Math.round((principal - settled) * 100) / 100);
  const status = remaining <= 0.01 ? 'settled' : 'open';
  return { totalAmount: principal, paidAmount: settled, remainingAmount: remaining, status };
}

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const query = { userId: uid };
    if (req.query.direction && ['receivable', 'payable'].includes(String(req.query.direction))) {
      query.direction = String(req.query.direction);
    }
    if (req.query.status && ['open', 'settled'].includes(String(req.query.status))) {
      query.status = String(req.query.status);
    }

    const items = await db.collection('debts').find(query).sort({ updatedAt: -1 }).toArray();

    const totalReceivable = items
      .filter((d) => d.direction === 'receivable' && d.status === 'open')
      .reduce((s, d) => s + (d.remainingAmount || 0), 0);

    const totalPayable = items
      .filter((d) => d.direction === 'payable' && d.status === 'open')
      .reduce((s, d) => s + (d.remainingAmount || 0), 0);

    res.json({
      ok: true,
      summary: {
        totalReceivable: Math.round(totalReceivable * 100) / 100,
        totalPayable: Math.round(totalPayable * 100) / 100,
      },
      debts: items,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const direction = String(req.body.direction || '').trim(); // 'receivable' (আমি পাবো) | 'payable' (আমাকে দিতে হবে)
    if (!['receivable', 'payable'].includes(direction)) {
      return res.status(400).json({ ok: false, message: 'ধরন (receivable বা payable) নির্বাচন করুন।' });
    }

    const personName = cleanString(req.body.personName, 100);
    if (!personName) {
      return res.status(400).json({ ok: false, message: 'ব্যক্তির নাম লিখুন।' });
    }

    const amount = parsePositiveAmount(req.body.amount, 'টাকার পরিমাণ');
    const now = new Date();
    const date = cleanString(req.body.date || todayIsoDate(), 20);
    const time = cleanString(req.body.time || currentTimeStr(), 20);

    const initialEntry = {
      _id: new ObjectId(),
      entryType: 'principal',
      amount,
      date,
      time,
      purpose: cleanString(req.body.purpose, 200),
      note: cleanString(req.body.note, 500),
      attachmentUrl: cleanString(req.body.attachmentUrl, 1000),
      createdAt: now,
    };

    const doc = {
      userId: uid,
      direction,
      personName,
      phone: cleanString(req.body.phone, 30),
      photoUrl: cleanString(req.body.photoUrl, 1000),
      dueDate: cleanString(req.body.dueDate, 20),
      totalAmount: amount,
      paidAmount: 0,
      remainingAmount: amount,
      status: 'open',
      entries: [initialEntry],
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('debts').insertOne(doc);

    await logActivity({
      userId: uid,
      category: 'debts',
      action: 'debt_created',
      title: `${direction === 'receivable' ? 'পাবো' : 'দিতে হবে'}: ${personName} (৳${amount})`,
    });

    res.status(201).json({ ok: true, debt: { _id: result.insertedId, ...doc } });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/entries', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'ধার-দেনা ID');

    const existing = await db.collection('debts').findOne({ _id, userId: uid });
    if (!existing) return res.status(404).json({ ok: false, message: 'তথ্য পাওয়া যায়নি।' });

    const entryType = String(req.body.entryType || 'repayment').trim(); // 'principal' | 'repayment'
    if (!['principal', 'repayment'].includes(entryType)) {
      return res.status(400).json({ ok: false, message: 'এন্ট্রির ধরন সঠিক নয়।' });
    }

    const amount = parsePositiveAmount(req.body.amount, 'টাকার পরিমাণ');
    if (entryType === 'repayment' && amount > existing.remainingAmount + 0.01) {
      return res.status(400).json({
        ok: false,
        message: `বাকি টাকার (৳${existing.remainingAmount}) চেয়ে বেশি পরিশোধ করা যাবে না।`,
      });
    }

    const now = new Date();
    const newEntry = {
      _id: new ObjectId(),
      entryType,
      amount,
      date: cleanString(req.body.date || todayIsoDate(), 20),
      time: cleanString(req.body.time || currentTimeStr(), 20),
      purpose: cleanString(req.body.purpose, 200),
      note: cleanString(req.body.note, 500),
      attachmentUrl: cleanString(req.body.attachmentUrl, 1000),
      createdAt: now,
    };

    const entries = [...(existing.entries || []), newEntry];
    const totals = recalcDebt(entries);

    await db.collection('debts').updateOne(
      { _id, userId: uid },
      { $set: { entries, ...totals, updatedAt: now } }
    );

    const updated = await db.collection('debts').findOne({ _id });
    res.status(201).json({ ok: true, debt: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const _id = toObjectId(req.params.id, 'ধার-দেনা ID');
    const del = await db.collection('debts').deleteOne({ _id, userId: req.user.uid });
    if (del.deletedCount === 0) {
      return res.status(404).json({ ok: false, message: 'তথ্য পাওয়া যায়নি।' });
    }
    res.json({ ok: true, message: 'রেকর্ড মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

export default router;
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
