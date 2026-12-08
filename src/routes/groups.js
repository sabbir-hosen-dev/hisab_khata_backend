import crypto from 'node:crypto';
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
import { calculateGroupAccounting, computeExpenseSplits } from '../lib/groupLedger.js';
import { buildPairKey, findPairGroup } from '../lib/friends.js';
import { logActivity, pushNotification } from '../lib/activity.js';

const router = Router();
router.use(requireAuth);

// Simple in-process concurrency lock per groupId to prevent race conditions on concurrent transactions
const groupLocks = new Map();
async function withGroupLock(groupIdStr, fn) {
  const prev = groupLocks.get(groupIdStr) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  groupLocks.set(groupIdStr, prev.then(() => next));
  try {
    await prev;
    return await fn();
  } finally {
    release();
    if (groupLocks.get(groupIdStr) === next) {
      groupLocks.delete(groupIdStr);
    }
  }
}

const generateInviteCode = () => crypto.randomBytes(4).toString('hex').toUpperCase();

async function getGroupAndAccess(db, groupId, uid) {
  const group = await db.collection('groups').findOne({ _id: groupId });
  if (!group) {
    const err = new Error('গ্রুপ খুঁজে পাওয়া যায়নি।');
    err.statusCode = 404;
    throw err;
  }

  const member = (group.members || []).find((m) => m.uid === uid);
  if (!member) {
    const err = new Error('এই গ্রুপের তথ্য দেখার অনুমতি আপনার নেই।');
    err.statusCode = 403;
    throw err;
  }

  const isReadOnly = Boolean(group.deletedAt) || member.status === 'removed';
  const isAdmin = !isReadOnly && (member.role === 'owner' || member.role === 'admin');
  const isOwner = !isReadOnly && member.role === 'owner';

  return { group, member, isReadOnly, isAdmin, isOwner };
}

// List all groups where user is an active or former member
router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;

    const groups = await db
      .collection('groups')
      .find({
        deletedAt: null,
        members: {
          $elemMatch: {
            uid,
            status: { $in: ['active', 'removed'] },
          },
        },
      })
      .sort({ updatedAt: -1 })
      .toArray();

    const groupIds = groups.map((g) => g._id);
    const [allTxs, allSettlements] = await Promise.all([
      db.collection('groupTransactions').find({ groupId: { $in: groupIds }, deletedAt: null }).toArray(),
      db.collection('groupSettlements').find({ groupId: { $in: groupIds } }).toArray(),
    ]);

    const txByGroup = new Map();
    for (const t of allTxs) {
      const k = t.groupId.toString();
      if (!txByGroup.has(k)) txByGroup.set(k, []);
      txByGroup.get(k).push(t);
    }

    const stByGroup = new Map();
    for (const s of allSettlements) {
      const k = s.groupId.toString();
      if (!stByGroup.has(k)) stByGroup.set(k, []);
      stByGroup.get(k).push(s);
    }

    const list = groups.map((g) => {
      const k = g._id.toString();
      const summary = calculateGroupAccounting({
        members: g.members,
        transactions: txByGroup.get(k) || [],
        settlements: stByGroup.get(k) || [],
      });
      const meMember = g.members.find((m) => m.uid === uid);
      return {
        ...g,
        myRole: meMember?.role || 'member',
        myStatus: meMember?.status || 'active',
        activeMemberCount: g.members.filter((m) => m.status === 'active').length,
        walletBalance: summary.walletBalance,
        totalGroupExpenses: summary.totalGroupExpenses,
        outstandingSettlementTotal: summary.outstandingSettlementTotal,
      };
    });

    res.json({ ok: true, groups: list });
  } catch (err) {
    next(err);
  }
});

// Create multi-member group
router.post('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const name = cleanString(req.body.name, 100);
    if (!name) {
      return res.status(400).json({ ok: false, message: 'গ্রুপের নাম লিখুন।' });
    }

    const userDoc = await db.collection('users').findOne({ uid });
    const initialBalance = parseNonNegativeAmount(req.body.initialBalance ?? 0, 'প্রারম্ভিক ব্যালেন্স');
    const now = new Date();

    const ownerMember = {
      uid,
      name: userDoc?.name || req.user.name || 'অ্যাডমিন',
      photoURL: userDoc?.photoURL || req.user.picture || '',
      role: 'owner',
      status: 'active',
      joinedAt: now,
    };

    const doc = {
      name,
      description: cleanString(req.body.description, 400),
      image: cleanString(req.body.image, 1000),
      category: cleanString(req.body.category || 'Friends', 40),
      currency: cleanString(req.body.currency || 'BDT', 10),
      ownerId: uid,
      inviteCode: generateInviteCode(),
      requireApproval: Boolean(req.body.requireApproval),
      defaultSplitMethod: cleanString(req.body.defaultSplitMethod || 'equal', 20),
      isPair: false,
      members: [ownerMember],
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('groups').insertOne(doc);

    if (initialBalance > 0) {
      await db.collection('groupTransactions').insertOne({
        groupId: result.insertedId,
        type: 'deposit',
        amount: initialBalance,
        paidByUid: uid,
        paidByName: ownerMember.name,
        paidSource: 'wallet',
        category: 'প্রারম্ভিক জমা',
        description: 'গ্রুপ তৈরির সময় প্রাথমিক জমা',
        date: todayIsoDate(),
        time: currentTimeStr(),
        createdBy: uid,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    await logActivity({
      userId: uid,
      category: 'groups',
      action: 'group_created',
      title: `নতুন গ্রুপ তৈরি: ${name}`,
    });

    res.status(201).json({ ok: true, group: { _id: result.insertedId, ...doc } });
  } catch (err) {
    next(err);
  }
});

// Create or get 2-member Pair Group with a friend
router.post('/pair', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const friendUid = cleanString(req.body.friendUid, 128);

    if (!friendUid || friendUid === uid) {
      return res.status(400).json({ ok: false, message: 'সঠিক বন্ধু নির্বাচন করুন।' });
    }

    const existing = await findPairGroup(db, uid, friendUid);
    if (existing) {
      return res.json({ ok: true, existing: true, group: existing });
    }

    const [meDoc, friendDoc] = await Promise.all([
      db.collection('users').findOne({ uid }),
      db.collection('users').findOne({ uid: friendUid }),
    ]);

    if (!friendDoc) {
      return res.status(404).json({ ok: false, message: 'বন্ধুর অ্যাকাউন্ট খুঁজে পাওয়া যায়নি।' });
    }

    const now = new Date();
    const meName = meDoc?.name || req.user.name || 'আমি';
    const friendName = friendDoc.name || 'বন্ধু';

    const doc = {
      name: `${meName} ও ${friendName}`,
      description: '২ জনের যৌথ হিসাব',
      image: '',
      category: 'Friends',
      currency: 'BDT',
      ownerId: uid,
      inviteCode: generateInviteCode(),
      requireApproval: false,
      defaultSplitMethod: 'equal',
      isPair: true,
      pairKey: buildPairKey(uid, friendUid),
      members: [
        {
          uid,
          name: meName,
          photoURL: meDoc?.photoURL || '',
          role: 'owner',
          status: 'active',
          joinedAt: now,
        },
        {
          uid: friendUid,
          name: friendName,
          photoURL: friendDoc.photoURL || '',
          role: 'admin',
          status: 'active',
          joinedAt: now,
        },
      ],
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('groups').insertOne(doc);
    res.status(201).json({ ok: true, group: { _id: result.insertedId, ...doc } });
  } catch (err) {
    next(err);
  }
});

// Join group via invite code
router.post('/join', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const inviteCode = cleanString(req.body.inviteCode, 30).toUpperCase();
    if (!inviteCode) {
      return res.status(400).json({ ok: false, message: 'ইনভাইট কোড লিখুন।' });
    }

    const group = await db.collection('groups').findOne({ inviteCode, deletedAt: null });
    if (!group) {
      return res.status(404).json({ ok: false, message: 'ইনভাইট কোডটি সঠিক নয়।' });
    }

    const existingMember = (group.members || []).find((m) => m.uid === uid);
    if (existingMember && existingMember.status === 'active') {
      return res.json({ ok: true, alreadyMember: true, group });
    }
    if (existingMember && existingMember.status === 'pending') {
      return res.json({
        ok: true,
        pending: true,
        message: 'আপনার জয়েন রিকোয়েস্ট অ্যাডমিনের অনুমোদনের অপেক্ষায় আছে।',
      });
    }

    const userDoc = await db.collection('users').findOne({ uid });
    const now = new Date();
    const status = group.requireApproval ? 'pending' : 'active';

    const nextMembers = (group.members || []).filter((m) => m.uid !== uid);
    nextMembers.push({
      uid,
      name: userDoc?.name || req.user.name || 'সদস্য',
      photoURL: userDoc?.photoURL || '',
      role: 'member',
      status,
      joinedAt: now,
    });

    await db.collection('groups').updateOne(
      { _id: group._id },
      { $set: { members: nextMembers, updatedAt: now } }
    );

    if (status === 'pending') {
      await pushNotification({
        userId: group.ownerId,
        type: 'info',
        title: 'নতুন গ্রুপ জয়েন রিকোয়েস্ট',
        message: `${userDoc?.name || 'একজন ব্যবহারকারী'} "${group.name}" গ্রুপে জয়েন করতে চান।`,
        link: `/groups/${group._id.toString()}`,
      });
    }

    const updated = await db.collection('groups').findOne({ _id: group._id });
    res.json({
      ok: true,
      pending: status === 'pending',
      message:
        status === 'pending'
          ? 'জয়েন রিকোয়েস্ট পাঠানো হয়েছে। অ্যাডমিন অনুমোদন করলে প্রবেশ করতে পারবেন।'
          : 'সফলভাবে গ্রুপে যুক্ত হয়েছেন।',
      group: updated,
    });
  } catch (err) {
    next(err);
  }
});

// Full Group Dashboard + Ledger Summary
router.get('/:groupId', async (req, res, next) => {
  try {
    const db = getDb();
    const groupId = toObjectId(req.params.groupId, 'গ্রুপ ID');
    const { group, member, isReadOnly, isAdmin, isOwner } = await getGroupAndAccess(
      db,
      groupId,
      req.user.uid
    );

    const [transactions, settlements] = await Promise.all([
      db
        .collection('groupTransactions')
        .find({ groupId, deletedAt: null })
        .sort({ date: -1, time: -1, createdAt: -1 })
        .toArray(),
      db
        .collection('groupSettlements')
        .find({ groupId })
        .sort({ date: -1, createdAt: -1 })
        .toArray(),
    ]);

    const accounting = calculateGroupAccounting({
      members: group.members,
      transactions,
      settlements,
    });

    res.json({
      ok: true,
      group,
      access: {
        role: member.role,
        status: member.status,
        isReadOnly,
        isAdmin,
        isOwner,
      },
      accounting,
      transactions,
      settlements,
    });
  } catch (err) {
    next(err);
  }
});

// Update group settings (Owner/Admin)
router.patch('/:groupId', async (req, res, next) => {
  try {
    const db = getDb();
    const groupId = toObjectId(req.params.groupId, 'গ্রুপ ID');
    const { isAdmin } = await getGroupAndAccess(db, groupId, req.user.uid);
    if (!isAdmin) {
      return res.status(403).json({ ok: false, message: 'শুধুমাত্র অ্যাডমিন গ্রুপ সেটিংস পরিবর্তন করতে পারবেন।' });
    }

    const updates = { updatedAt: new Date() };
    if (req.body.name !== undefined) {
      const name = cleanString(req.body.name, 100);
      if (!name) return res.status(400).json({ ok: false, message: 'গ্রুপের নাম খালি রাখা যাবে না।' });
      updates.name = name;
    }
    if (req.body.description !== undefined) updates.description = cleanString(req.body.description, 400);
    if (req.body.image !== undefined) updates.image = cleanString(req.body.image, 1000);
    if (req.body.category !== undefined) updates.category = cleanString(req.body.category, 40);
    if (req.body.requireApproval !== undefined) updates.requireApproval = Boolean(req.body.requireApproval);
    if (req.body.defaultSplitMethod !== undefined) {
      updates.defaultSplitMethod = cleanString(req.body.defaultSplitMethod, 20);
    }

    await db.collection('groups').updateOne({ _id: groupId }, { $set: updates });
    const updated = await db.collection('groups').findOne({ _id: groupId });
    res.json({ ok: true, group: updated });
  } catch (err) {
    next(err);
  }
});

// Soft-delete group (Owner only)
router.delete('/:groupId', async (req, res, next) => {
  try {
    const db = getDb();
    const groupId = toObjectId(req.params.groupId, 'গ্রুপ ID');
    const { isOwner } = await getGroupAndAccess(db, groupId, req.user.uid);
    if (!isOwner) {
      return res.status(403).json({ ok: false, message: 'শুধুমাত্র গ্রুপ ওনার গ্রুপটি মুছতে পারবেন।' });
    }

    const now = new Date();
    await db.collection('groups').updateOne(
      { _id: groupId },
      { $set: { deletedAt: now, updatedAt: now } }
    );
    res.json({ ok: true, message: 'গ্রুপটি মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

// Approve pending member
router.post('/:groupId/members/:memberUid/approve', async (req, res, next) => {
  try {
    const db = getDb();
    const groupId = toObjectId(req.params.groupId, 'গ্রুপ ID');
    const { group, isAdmin } = await getGroupAndAccess(db, groupId, req.user.uid);
    if (!isAdmin) {
      return res.status(403).json({ ok: false, message: 'অনুমোদন করার অধিকার আপনার নেই।' });
    }

    const targetUid = String(req.params.memberUid);
    const nextMembers = (group.members || []).map((m) =>
      m.uid === targetUid ? { ...m, status: 'active', joinedAt: new Date() } : m
    );

    await db.collection('groups').updateOne(
      { _id: groupId },
      { $set: { members: nextMembers, updatedAt: new Date() } }
    );
    res.json({ ok: true, members: nextMembers });
  } catch (err) {
    next(err);
  }
});

// Remove member or leave group (marks status='removed' so former member retains read-only access)
router.delete('/:groupId/members/:memberUid', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const groupId = toObjectId(req.params.groupId, 'গ্রুপ ID');
    const targetUid = String(req.params.memberUid);

    const { group, isAdmin } = await getGroupAndAccess(db, groupId, uid);
    if (targetUid !== uid && !isAdmin) {
      return res.status(403).json({ ok: false, message: 'সদস্য সরানোর অনুমতি আপনার নেই।' });
    }
    if (targetUid === group.ownerId) {
      return res.status(400).json({ ok: false, message: 'গ্রুপ ওনারকে সরানো যাবে না।' });
    }

    const nextMembers = (group.members || []).map((m) =>
      m.uid === targetUid ? { ...m, status: 'removed', removedAt: new Date() } : m
    );

    await db.collection('groups').updateOne(
      { _id: groupId },
      { $set: { members: nextMembers, updatedAt: new Date() } }
    );
    res.json({ ok: true, members: nextMembers });
  } catch (err) {
    next(err);
  }
});

// Add Money to Group Wallet (+ টাকা জমা)
router.post('/:groupId/deposits', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const groupId = toObjectId(req.params.groupId, 'গ্রুপ ID');

    const result = await withGroupLock(groupId.toString(), async () => {
      const { group, isReadOnly } = await getGroupAndAccess(db, groupId, uid);
      if (isReadOnly) {
        const err = new Error('এই গ্রুপে নতুন লেনদেন যোগ করার অনুমতি নেই।');
        err.statusCode = 403;
        throw err;
      }

      const amount = parsePositiveAmount(req.body.amount, 'জমার পরিমাণ');
      const paidByUid = cleanString(req.body.paidByUid || uid, 128);
      const depositor = (group.members || []).find((m) => m.uid === paidByUid && m.status === 'active');
      if (!depositor) {
        const err = new Error('সঠিক সক্রিয় সদস্য নির্বাচন করুন।');
        err.statusCode = 400;
        throw err;
      }

      const now = new Date();
      const txDoc = {
        groupId,
        type: 'deposit',
        amount,
        paidByUid: depositor.uid,
        paidByName: depositor.name,
        paidSource: 'wallet',
        category: cleanString(req.body.purpose || 'ওয়ালেট জমা', 100),
        description: cleanString(req.body.purpose || 'গ্রুপ ওয়ালেটে টাকা জমা', 200),
        note: cleanString(req.body.note, 500),
        date: cleanString(req.body.date || todayIsoDate(), 20),
        time: cleanString(req.body.time || currentTimeStr(), 20),
        createdBy: uid,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      const inserted = await db.collection('groupTransactions').insertOne(txDoc);
      await db.collection('groups').updateOne({ _id: groupId }, { $set: { updatedAt: now } });

      return { _id: inserted.insertedId, ...txDoc };
    });

    res.status(201).json({ ok: true, transaction: result });
  } catch (err) {
    next(err);
  }
});

// Add Group Expense (+ খরচ যোগ - Group Wallet OR Personal Pocket, Equal/Custom/Percentage)
router.post('/:groupId/expenses', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const groupId = toObjectId(req.params.groupId, 'গ্রুপ ID');

    const createdTx = await withGroupLock(groupId.toString(), async () => {
      const { group, isReadOnly } = await getGroupAndAccess(db, groupId, uid);
      if (isReadOnly) {
        const err = new Error('এই গ্রুপে খরচ যোগ করার অনুমতি নেই।');
        err.statusCode = 403;
        throw err;
      }

      const title = cleanString(req.body.title || req.body.description, 150);
      if (!title) {
        const err = new Error('খরচের শিরোনাম লিখুন।');
        err.statusCode = 400;
        throw err;
      }

      const amount = parsePositiveAmount(req.body.amount, 'খরচের পরিমাণ');
      const paidSource = String(req.body.paidSource || 'wallet').trim(); // 'wallet' | 'personal'
      if (!['wallet', 'personal'].includes(paidSource)) {
        const err = new Error('পেমেন্ট মাধ্যম (wallet বা personal) সঠিক নয়।');
        err.statusCode = 400;
        throw err;
      }

      const activeMembers = (group.members || []).filter((m) => m.status === 'active');
      const activeUids = new Set(activeMembers.map((m) => m.uid));

      let paidByUid = uid;
      let paidByName = 'গ্রুপ ওয়ালেট';

      if (paidSource === 'personal') {
        paidByUid = cleanString(req.body.paidByUid || uid, 128);
        const payer = activeMembers.find((m) => m.uid === paidByUid);
        if (!payer) {
          const err = new Error('যিনি নিজের পকেট থেকে খরচ করেছেন তাকে নির্বাচন করুন।');
          err.statusCode = 400;
          throw err;
        }
        paidByName = payer.name;
      } else {
        // Check wallet balance before allowing wallet-funded expense
        const [txs, sts] = await Promise.all([
          db.collection('groupTransactions').find({ groupId, deletedAt: null }).toArray(),
          db.collection('groupSettlements').find({ groupId }).toArray(),
        ]);
        const currentSummary = calculateGroupAccounting({
          members: group.members,
          transactions: txs,
          settlements: sts,
        });
        if (amount > currentSummary.walletBalance + 0.01) {
          const err = new Error(
            `গ্রুপ ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই (বর্তমান ব্যালেন্স: ৳${currentSummary.walletBalance})।`
          );
          err.statusCode = 400;
          throw err;
        }
      }

      const splitMethod = String(req.body.splitMethod || 'equal');
      const participants = Array.isArray(req.body.participants)
        ? req.body.participants
        : activeMembers.map((m) => m.uid);

      const splits = computeExpenseSplits({
        amount,
        splitMethod,
        participants,
        customSplits: req.body.splits || [],
      });

      for (const sp of splits) {
        if (!activeUids.has(sp.uid)) {
          const err = new Error('অবৈধ সদস্যকে খরচের ভাগে যুক্ত করা হয়েছে।');
          err.statusCode = 400;
          throw err;
        }
      }

      const memberNameMap = new Map(activeMembers.map((m) => [m.uid, m.name]));
      const enrichedSplits = splits.map((sp) => ({
        ...sp,
        name: memberNameMap.get(sp.uid) || 'সদস্য',
      }));

      const now = new Date();
      const txDoc = {
        groupId,
        type: 'expense',
        title,
        description: cleanString(req.body.description || title, 300),
        amount,
        category: cleanString(req.body.category || 'খাবার', 60),
        paidSource,
        paidByUid: paidSource === 'personal' ? paidByUid : null,
        paidByName,
        splitMethod,
        splits: enrichedSplits,
        date: cleanString(req.body.date || todayIsoDate(), 20),
        time: cleanString(req.body.time || currentTimeStr(), 20),
        note: cleanString(req.body.note, 500),
        attachmentUrl: cleanString(req.body.attachmentUrl, 1000),
        createdBy: uid,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      const inserted = await db.collection('groupTransactions').insertOne(txDoc);
      await db.collection('groups').updateOne({ _id: groupId }, { $set: { updatedAt: now } });

      return { _id: inserted.insertedId, ...txDoc };
    });

    res.status(201).json({ ok: true, transaction: createdTx });
  } catch (err) {
    next(err);
  }
});

// Delete group transaction
router.delete('/:groupId/transactions/:txId', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const groupId = toObjectId(req.params.groupId, 'গ্রুপ ID');
    const txId = toObjectId(req.params.txId, 'লেনদেন ID');

    await withGroupLock(groupId.toString(), async () => {
      const { isAdmin, isReadOnly } = await getGroupAndAccess(db, groupId, uid);
      if (isReadOnly) {
        const err = new Error('এই গ্রুপে পরিবর্তন করার অনুমতি নেই।');
        err.statusCode = 403;
        throw err;
      }

      const tx = await db.collection('groupTransactions').findOne({ _id: txId, groupId, deletedAt: null });
      if (!tx) {
        const err = new Error('লেনদেন খুঁজে পাওয়া যায়নি।');
        err.statusCode = 404;
        throw err;
      }

      if (tx.createdBy !== uid && !isAdmin) {
        const err = new Error('শুধুমাত্র অ্যাডমিন বা যিনি লেনদেনটি যোগ করেছেন তিনি মুছতে পারবেন।');
        err.statusCode = 403;
        throw err;
      }

      const now = new Date();
      await db.collection('groupTransactions').updateOne(
        { _id: txId },
        { $set: { deletedAt: now, deletedBy: uid, updatedAt: now } }
      );
      await db.collection('groups').updateOne({ _id: groupId }, { $set: { updatedAt: now } });
    });

    res.json({ ok: true, message: 'গ্রুপ লেনদেন মুছে ফেলা হয়েছে।' });
  } catch (err) {
    next(err);
  }
});

// Record Member Settlement (পাওনা পরিশোধ)
router.post('/:groupId/settlements', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const groupId = toObjectId(req.params.groupId, 'গ্রুপ ID');

    const settlement = await withGroupLock(groupId.toString(), async () => {
      const { group, isReadOnly } = await getGroupAndAccess(db, groupId, uid);
      if (isReadOnly) {
        const err = new Error('এই গ্রুপে সেটেলমেন্ট করার অনুমতি নেই।');
        err.statusCode = 403;
        throw err;
      }

      const payerUid = cleanString(req.body.payerUid, 128);
      const receiverUid = cleanString(req.body.receiverUid, 128);
      if (!payerUid || !receiverUid || payerUid === receiverUid) {
        const err = new Error('সঠিক প্রদানকারী ও গ্রহণকারী সদস্য নির্বাচন করুন।');
        err.statusCode = 400;
        throw err;
      }

      const amount = parsePositiveAmount(req.body.amount, 'পরিশোধের পরিমাণ');

      const [txs, sts] = await Promise.all([
        db.collection('groupTransactions').find({ groupId, deletedAt: null }).toArray(),
        db.collection('groupSettlements').find({ groupId }).toArray(),
      ]);

      const currentSummary = calculateGroupAccounting({
        members: group.members,
        transactions: txs,
        settlements: sts,
      });

      const payerSummary = currentSummary.members.find((m) => m.uid === payerUid);
      const receiverSummary = currentSummary.members.find((m) => m.uid === receiverUid);

      if (!payerSummary || !receiverSummary) {
        const err = new Error('সদস্য খুঁজে পাওয়া যায়নি।');
        err.statusCode = 404;
        throw err;
      }

      if (!req.body.allowOverpay && amount > payerSummary.toPay + 0.01) {
        const err = new Error(
          `${payerSummary.name}-এর সর্বোচ্চ দেনা ৳${payerSummary.toPay}। এর বেশি পরিশোধ করা যাবে না।`
        );
        err.statusCode = 400;
        throw err;
      }

      const now = new Date();
      const doc = {
        groupId,
        payerUid,
        payerName: payerSummary.name,
        receiverUid,
        receiverName: receiverSummary.name,
        amount,
        paymentMethod: cleanString(req.body.paymentMethod || 'Cash', 40),
        date: cleanString(req.body.date || todayIsoDate(), 20),
        time: cleanString(req.body.time || currentTimeStr(), 20),
        note: cleanString(req.body.note, 500),
        createdBy: uid,
        createdAt: now,
      };

      const inserted = await db.collection('groupSettlements').insertOne(doc);
      await db.collection('groups').updateOne({ _id: groupId }, { $set: { updatedAt: now } });

      return { _id: inserted.insertedId, ...doc };
    });

    res.status(201).json({ ok: true, settlement });
  } catch (err) {
    next(err);
  }
});

export default router;
