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
import { logActivity, pushNotification } from '../lib/activity.js';

const router = Router();
router.use(requireAuth);

async function checkBudgetAlert(db, uid, category, dateStr) {
  const monthPrefix = String(dateStr || todayIsoDate()).slice(0, 7);
  const budgets = await db
    .collection('budgets')
    .find({
      userId: uid,
      $or: [{ category }, { category: 'ALL' }],
    })
    .toArray();

  if (budgets.length === 0) return;

  for (const b of budgets) {
    const match = {
      userId: uid,
      type: 'expense',
      deletedAt: null,
      date: { $regex: `^${escapeRegex(monthPrefix)}` },
    };
    if (b.category !== 'ALL') match.category = b.category;

    const agg = await db
      .collection('transactions')
      .aggregate([{ $match: match }, { $group: { _id: null, total: { $sum: '$amount' } } }])
      .toArray();

    const spent = agg[0]?.total || 0;
    const pct = b.amount > 0 ? Math.round((spent / b.amount) * 100) : 0;

    if (pct >= 80) {
      await pushNotification({
        userId: uid,
        type: pct >= 100 ? 'warning' : 'info',
        title: pct >= 100 ? 'বাজেট সীমা অতিক্রম করেছে!' : 'বাজেট সতর্কতা',
        message: `${b.category === 'ALL' ? 'মাসিক মোট' : b.category} বাজেটের ${pct}% (৳${spent} / ৳${b.amount}) ব্যবহৃত হয়েছে।`,
        link: '/amar-hisab',
      });
    }
  }
}

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const {
      type,
      category,
      accountId,
      search,
      from,
      to,
      minAmount,
      maxAmount,
      includeDeleted,
      onlyDeleted,
      sort = 'newest',
      page = '1',
      limit = '50',
    } = req.query;

    const query = { userId: uid };
    if (onlyDeleted === 'true') {
      query.deletedAt = { $ne: null };
    } else if (includeDeleted !== 'true') {
      query.deletedAt = null;
    }

    if (type && ['income', 'expense', 'transfer'].includes(String(type))) {
      query.type = String(type);
    }
    if (category) query.category = String(category);
    if (accountId) query.accountId = toObjectId(accountId, 'অ্যাকাউন্ট ID');

    if (from || to) {
      query.date = {};
      if (from) query.date.$gte = String(from);
      if (to) query.date.$lte = String(to);
    }

    if (minAmount || maxAmount) {
      query.amount = {};
      if (minAmount) query.amount.$gte = Number(minAmount);
      if (maxAmount) query.amount.$lte = Number(maxAmount);
    }

    if (search) {
      const rx = escapeRegex(String(search).trim());
      query.$or = [
        { description: { $regex: rx, $options: 'i' } },
        { category: { $regex: rx, $options: 'i' } },
        { note: { $regex: rx, $options: 'i' } },
        { paymentMethod: { $regex: rx, $options: 'i' } },
      ];
    }

    const sortSpec =
      sort === 'oldest'
        ? { date: 1, time: 1, createdAt: 1 }
        : sort === 'amount_desc'
          ? { amount: -1, date: -1 }
          : sort === 'amount_asc'
            ? { amount: 1, date: -1 }
            : { date: -1, time: -1, createdAt: -1 };

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(200, Math.max(1, Number(limit) || 50));
    const skip = (pageNum - 1) * limitNum;

    const [items, total, accounts] = await Promise.all([
      db.collection('transactions').find(query).sort(sortSpec).skip(skip).limit(limitNum).toArray(),
      db.collection('transactions').countDocuments(query),
      db.collection('accounts').find({ userId: uid }).toArray(),
    ]);

    const accMap = new Map(accounts.map((a) => [a._id.toString(), a]));
    const enriched = items.map((tx) => ({
      ...tx,
      accountName: accMap.get(String(tx.accountId || ''))?.name || 'ক্যাশ',
    }));

    res.json({
      ok: true,
      total,
      page: pageNum,
      limit: limitNum,
      transactions: enriched,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const type = String(req.body.type || '').trim();

    if (!['income', 'expense'].includes(type)) {
      return res.status(400).json({ ok: false, message: 'লেনদেনের ধরন (income বা expense) সঠিক নয়।' });
    }

    const amount = parsePositiveAmount(req.body.amount, 'টাকার পরিমাণ');
    const category = cleanString(req.body.category, 80);
    if (!category) {
      return res.status(400).json({ ok: false, message: 'ক্যাটাগরি নির্বাচন করুন।' });
    }

    let account = null;
    if (req.body.accountId) {
      const accountId = toObjectId(req.body.accountId, 'অ্যাকাউন্ট ID');
      account = await db.collection('accounts').findOne({ _id: accountId, userId: uid });
    } else {
      account = await db.collection('accounts').findOne({ userId: uid, isArchived: { $ne: true } });
    }

    if (!account) {
      return res.status(404).json({ ok: false, message: 'অ্যাকাউন্ট খুঁজে পাওয়া যায়নি।' });
    }

    const clientRequestId = cleanString(req.body.clientRequestId, 120);
    if (clientRequestId) {
      const duplicate = await db.collection('transactions').findOne({ userId: uid, clientRequestId });
      if (duplicate) {
        return res.status(200).json({ ok: true, duplicate: true, transaction: duplicate });
      }
    }

    const now = new Date();
    const date = cleanString(req.body.date || todayIsoDate(), 20);
    const time = cleanString(req.body.time || currentTimeStr(), 20);

    const doc = {
      userId: uid,
      type,
      amount,
      category,
      accountId: account._id,
      date,
      time,
      description: cleanString(req.body.description || category, 200),
      note: cleanString(req.body.note, 1000),
      paymentMethod: cleanString(req.body.paymentMethod || account.name, 60),
      attachmentUrl: cleanString(req.body.attachmentUrl, 1000),
      ...(clientRequestId ? { clientRequestId } : {}),
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('transactions').insertOne(doc);

    const delta = type === 'income' ? amount : -amount;
    await db.collection('accounts').updateOne(
      { _id: account._id, userId: uid },
      { $inc: { currentBalance: delta }, $set: { updatedAt: now } }
    );

    if (type === 'expense') {
      await checkBudgetAlert(db, uid, category, date);
    }

    await logActivity({
      userId: uid,
      category: 'transactions',
      action: type === 'income' ? 'income_added' : 'expense_added',
      title: `${type === 'income' ? 'আয়' : 'খরচ'}: ${doc.description} (৳${amount})`,
    });

    res.status(201).json({
      ok: true,
      transaction: {
        _id: result.insertedId,
        ...doc,
        accountName: account.name,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const _id = toObjectId(req.params.id, 'লেনদেন ID');
    const tx = await db.collection('transactions').findOne({ _id, userId: req.user.uid });
    if (!tx) return res.status(404).json({ ok: false, message: 'লেনদেন পাওয়া যায়নি।' });
    res.json({ ok: true, transaction: tx });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'লেনদেন ID');

    const existing = await db.collection('transactions').findOne({ _id, userId: uid });
    if (!existing) return res.status(404).json({ ok: false, message: 'লেনদেন পাওয়া যায়নি।' });
    if (existing.type === 'transfer') {
      return res.status(400).json({ ok: false, message: 'ইন্টারনাল ট্রান্সফার সরাসরি এডিট করা যায় না।' });
    }

    const newType = req.body.type !== undefined ? String(req.body.type) : existing.type;
    if (!['income', 'expense'].includes(newType)) {
      return res.status(400).json({ ok: false, message: 'লেনদেনের ধরন সঠিক নয়।' });
    }

    const newAmount =
      req.body.amount !== undefined
        ? parsePositiveAmount(req.body.amount, 'টাকার পরিমাণ')
        : existing.amount;

    const newAccountId =
      req.body.accountId !== undefined
        ? toObjectId(req.body.accountId, 'অ্যাকাউন্ট ID')
        : existing.accountId;

    const targetAccount = await db.collection('accounts').findOne({ _id: newAccountId, userId: uid });
    if (!targetAccount) {
      return res.status(404).json({ ok: false, message: 'নির্বাচিত অ্যাকাউন্ট পাওয়া যায়নি।' });
    }

    const now = new Date();

    // Reverse old impact if transaction was active
    if (!existing.deletedAt && existing.accountId) {
      const oldDelta = existing.type === 'income' ? -existing.amount : existing.amount;
      await db.collection('accounts').updateOne(
        { _id: existing.accountId, userId: uid },
        { $inc: { currentBalance: oldDelta }, $set: { updatedAt: now } }
      );
    }

    // Apply new impact if active
    if (!existing.deletedAt) {
      const newDelta = newType === 'income' ? newAmount : -newAmount;
      await db.collection('accounts').updateOne(
        { _id: newAccountId, userId: uid },
        { $inc: { currentBalance: newDelta }, $set: { updatedAt: now } }
      );
    }

    const updates = {
      type: newType,
      amount: newAmount,
      accountId: newAccountId,
      category: req.body.category !== undefined ? cleanString(req.body.category, 80) : existing.category,
      date: req.body.date !== undefined ? cleanString(req.body.date, 20) : existing.date,
      time: req.body.time !== undefined ? cleanString(req.body.time, 20) : existing.time,
      description:
        req.body.description !== undefined ? cleanString(req.body.description, 200) : existing.description,
      note: req.body.note !== undefined ? cleanString(req.body.note, 1000) : existing.note,
      paymentMethod:
        req.body.paymentMethod !== undefined
          ? cleanString(req.body.paymentMethod, 60)
          : existing.paymentMethod,
      attachmentUrl:
        req.body.attachmentUrl !== undefined
          ? cleanString(req.body.attachmentUrl, 1000)
          : existing.attachmentUrl,
      updatedAt: now,
    };

    await db.collection('transactions').updateOne({ _id, userId: uid }, { $set: updates });
    const updated = await db.collection('transactions').findOne({ _id });

    await logActivity({
      userId: uid,
      category: 'transactions',
      action: 'transaction_updated',
      title: `লেনদেন আপডেট: ${updated.description}`,
    });

    res.json({ ok: true, transaction: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'লেনদেন ID');
    const permanent = req.query.permanent === 'true';

    const existing = await db.collection('transactions').findOne({ _id, userId: uid });
    if (!existing) return res.status(404).json({ ok: false, message: 'লেনদেন পাওয়া যায়নি।' });

    const now = new Date();

    // Reverse financial impact if not already soft-deleted
    if (!existing.deletedAt) {
      if (existing.type === 'transfer') {
        await Promise.all([
          db.collection('accounts').updateOne(
            { _id: existing.accountId, userId: uid },
            { $inc: { currentBalance: existing.amount }, $set: { updatedAt: now } }
          ),
          db.collection('accounts').updateOne(
            { _id: existing.toAccountId, userId: uid },
            { $inc: { currentBalance: -existing.amount }, $set: { updatedAt: now } }
          ),
        ]);
      } else if (existing.accountId) {
        const reverseDelta = existing.type === 'income' ? -existing.amount : existing.amount;
        await db.collection('accounts').updateOne(
          { _id: existing.accountId, userId: uid },
          { $inc: { currentBalance: reverseDelta }, $set: { updatedAt: now } }
        );
      }
    }

    if (permanent) {
      await db.collection('transactions').deleteOne({ _id, userId: uid });
      return res.json({ ok: true, message: 'লেনদেন স্থায়ীভাবে মুছে ফেলা হয়েছে।' });
    }

    await db.collection('transactions').updateOne(
      { _id, userId: uid },
      { $set: { deletedAt: now, updatedAt: now } }
    );

    await logActivity({
      userId: uid,
      category: 'transactions',
      action: 'transaction_trashed',
      title: `লেনদেন ট্র্যাশে পাঠানো হয়েছে: ${existing.description}`,
    });

    res.json({ ok: true, message: 'লেনদেন ট্র্যাশে সরানো হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/restore', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'লেনদেন ID');

    const existing = await db.collection('transactions').findOne({ _id, userId: uid });
    if (!existing) return res.status(404).json({ ok: false, message: 'লেনদেন পাওয়া যায়নি।' });
    if (!existing.deletedAt) {
      return res.json({ ok: true, transaction: existing });
    }

    const now = new Date();
    if (existing.type === 'transfer') {
      await Promise.all([
        db.collection('accounts').updateOne(
          { _id: existing.accountId, userId: uid },
          { $inc: { currentBalance: -existing.amount }, $set: { updatedAt: now } }
        ),
        db.collection('accounts').updateOne(
          { _id: existing.toAccountId, userId: uid },
          { $inc: { currentBalance: existing.amount }, $set: { updatedAt: now } }
        ),
      ]);
    } else if (existing.accountId) {
      const applyDelta = existing.type === 'income' ? existing.amount : -existing.amount;
      await db.collection('accounts').updateOne(
        { _id: existing.accountId, userId: uid },
        { $inc: { currentBalance: applyDelta }, $set: { updatedAt: now } }
      );
    }

    await db.collection('transactions').updateOne(
      { _id, userId: uid },
      { $set: { deletedAt: null, updatedAt: now } }
    );

    const restored = await db.collection('transactions').findOne({ _id });
    res.json({ ok: true, transaction: restored });
  } catch (err) {
    next(err);
  }
});

export default router;
