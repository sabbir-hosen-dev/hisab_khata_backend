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
