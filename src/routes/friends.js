import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { cleanString, toObjectId } from '../middleware/validate.js';
import { findPairGroup, findUserByIdentifier, listFriendUids } from '../lib/friends.js';
import { pushNotification } from '../lib/activity.js';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;

    const [friendUids, pendingRequests] = await Promise.all([
      listFriendUids(db, uid),
      db
        .collection('friendRequests')
        .find({
          status: 'pending',
          $or: [{ fromUid: uid }, { toUid: uid }],
        })
        .sort({ createdAt: -1 })
        .toArray(),
    ]);

    const relatedUids = new Set(friendUids);
    for (const r of pendingRequests) {
      relatedUids.add(r.fromUid);
      relatedUids.add(r.toUid);
    }

    const users = await db
      .collection('users')
      .find({ uid: { $in: Array.from(relatedUids) } }, { projection: { _id: 0, settings: 0 } })
      .toArray();
    const userMap = new Map(users.map((u) => [u.uid, u]));

    const friends = await Promise.all(
      friendUids.map(async (fUid) => {
        const u = userMap.get(fUid) || { uid: fUid, name: 'বন্ধু' };
        const pairGroup = await findPairGroup(db, uid, fUid);
        return {
          ...u,
          pairGroupId: pairGroup ? pairGroup._id.toString() : null,
        };
      })
    );

    const incoming = pendingRequests
      .filter((r) => r.toUid === uid)
      .map((r) => ({ ...r, fromUser: userMap.get(r.fromUid) || null }));

    const outgoing = pendingRequests
      .filter((r) => r.fromUid === uid)
      .map((r) => ({ ...r, toUser: userMap.get(r.toUid) || null }));

    res.json({ ok: true, friends, incoming, outgoing });
  } catch (err) {
    next(err);
  }
});

router.post('/request', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const identifier = cleanString(req.body.identifier || req.body.email || req.body.phone, 120);

    if (!identifier) {
      return res.status(400).json({ ok: false, message: 'বন্ধুর ইমেইল বা ফোন নম্বর দিন।' });
    }

    const target = await findUserByIdentifier(db, identifier);
    if (!target) {
      return res.status(404).json({ ok: false, message: 'এই তথ্যে কোনো ব্যবহারকারী খুঁজে পাওয়া যায়নি।' });
    }
    if (target.uid === uid) {
      return res.status(400).json({ ok: false, message: 'নিজেকে ফ্রেন্ড রিকোয়েস্ট পাঠানো যাবে না।' });
    }

    const existing = await db.collection('friendRequests').findOne({
      status: { $in: ['pending', 'accepted'] },
      $or: [
        { fromUid: uid, toUid: target.uid },
        { fromUid: target.uid, toUid: uid },
      ],
    });

    if (existing) {
      return res.status(400).json({
        ok: false,
        message:
          existing.status === 'accepted'
            ? 'আপনারা ইতিমধ্যেই বন্ধু তালিকাভুক্ত আছেন।'
            : 'ইতিমধ্যেই একটি ফ্রেন্ড রিকোয়েস্ট পাঠানো আছে।',
      });
    }

    const now = new Date();
    const doc = {
      fromUid: uid,
      toUid: target.uid,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('friendRequests').insertOne(doc);

    await pushNotification({
      userId: target.uid,
      type: 'info',
      title: 'নতুন ফ্রেন্ড রিকোয়েস্ট',
      message: `${req.user.name || req.user.email || 'একজন ব্যবহারকারী'} আপনাকে ফ্রেন্ড রিকোয়েস্ট পাঠিয়েছেন।`,
      link: '/groups',
    });

    res.status(201).json({ ok: true, request: { _id: result.insertedId, ...doc } });
  } catch (err) {
    next(err);
  }
});

router.post('/requests/:id/respond', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const _id = toObjectId(req.params.id, 'রিকোয়েস্ট ID');
    const action = String(req.body.action || '').trim(); // 'accept' | 'decline' | 'cancel'

    const reqDoc = await db.collection('friendRequests').findOne({ _id, status: 'pending' });
    if (!reqDoc) {
      return res.status(404).json({ ok: false, message: 'ফ্রেন্ড রিকোয়েস্ট পাওয়া যায়নি।' });
    }

    if (action === 'cancel') {
      if (reqDoc.fromUid !== uid) {
        return res.status(403).json({ ok: false, message: 'অনুমতি নেই।' });
      }
      await db.collection('friendRequests').deleteOne({ _id });
      return res.json({ ok: true, message: 'রিকোয়েস্ট বাতিল করা হয়েছে।' });
    }

    if (reqDoc.toUid !== uid) {
      return res.status(403).json({ ok: false, message: 'অনুমতি নেই।' });
    }

    if (!['accept', 'decline'].includes(action)) {
      return res.status(400).json({ ok: false, message: 'সঠিক অ্যাকশন নির্বাচন করুন।' });
    }

    const status = action === 'accept' ? 'accepted' : 'declined';
    await db.collection('friendRequests').updateOne(
      { _id },
      { $set: { status, updatedAt: new Date() } }
    );

    res.json({
      ok: true,
      status,
      message: action === 'accept' ? 'ফ্রেন্ড রিকোয়েস্ট গ্রহণ করা হয়েছে।' : 'রিকোয়েস্ট প্রত্যাখ্যান করা হয়েছে।',
    });
  } catch (err) {
    next(err);
  }
});

export default router;
