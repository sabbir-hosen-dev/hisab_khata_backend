<<<<<<< HEAD
import { Router } from 'express'
import { z } from 'zod'
import { col, withTx } from '../config/db.js'
import { wrap, notFound, conflict, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { notify } from '../lib/activity.js'
import { pairKey } from '../lib/friends.js'
import { newId } from '../lib/util.js'

// Friends: request by e-mail -> the other person accepts or rejects. Removing a friend never touches shared groups or their history.
const r = Router()
const pub = (u) => ({ userId: u._id, name: u.fullName, photoURL: u.photoURL || '' })

r.get('/', wrap(async (req, res) => {
  const uid = req.user.uid
  const [ships, incoming, outgoing] = await Promise.all([
    col('friendships').find({ userIds: uid, status: 'active' }).toArray(),
    col('friendRequests').find({ toId: uid, status: 'pending' }).sort({ createdAt: -1 }).toArray(),
    col('friendRequests').find({ fromId: uid, status: 'pending' }).sort({ createdAt: -1 }).toArray(),
  ])
  const ids = ships.map((s) => s.userIds.find((x) => x !== uid))
  const users = await col('users').find({ _id: { $in: ids } }).toArray()
  res.json({
    friends: users.map((u) => ({ ...pub(u), since: ships.find((s) => s.userIds.includes(u._id))?.since })),
    incoming: incoming.map((q) => ({ _id: q._id, userId: q.fromId, name: q.fromName, photoURL: q.fromPhoto, createdAt: q.createdAt })),
    outgoing: outgoing.map((q) => ({ _id: q._id, userId: q.toId, name: q.toName, photoURL: q.toPhoto, createdAt: q.createdAt })),
  })
}))

r.post('/requests', validate({ body: z.object({ email: z.string().trim().toLowerCase().email('সঠিক ইমেইল দিন') }) }), wrap(async (req, res) => {
  const uid = req.user.uid
  const target = await col('users').findOne({ email: req.body.email })
  if (!target) throw notFound('এই ইমেইলে কোনো ব্যবহারকারী পাওয়া যায়নি। আগে তাকে অ্যাপে রেজিস্টার করতে বলুন।')
  if (target._id === uid) throw unprocessable('নিজেকে বন্ধুত্বের অনুরোধ পাঠানো যায় না।', 'SELF_REQUEST')
  const key = pairKey(uid, target._id)
  if (await col('friendships').findOne({ _id: key, status: 'active' })) throw conflict('আপনারা ইতিমধ্যে বন্ধু।', 'ALREADY_FRIENDS')
  const existing = await col('friendRequests').findOne({ pairKey: key, status: 'pending' })
  if (existing) throw conflict(existing.fromId === uid ? 'অনুরোধ ইতিমধ্যে পাঠানো হয়েছে।' : 'এই ব্যবহারকারী আপনাকে আগেই অনুরোধ পাঠিয়েছেন — অনুরোধ তালিকা থেকে গ্রহণ করুন।', 'REQUEST_EXISTS')
  const me = await col('users').findOne({ _id: uid })
  const doc = { _id: newId('FR'), pairKey: key, fromId: uid, toId: target._id, fromName: me?.fullName || '', fromPhoto: me?.photoURL || '', toName: target.fullName || '', toPhoto: target.photoURL || '', status: 'pending', createdAt: new Date() }
  await col('friendRequests').insertOne(doc) // unique partial index on pairKey(pending) makes concurrent duplicates impossible
  await notify(target._id, { type: 'friend_request', title: 'বন্ধুত্বের অনুরোধ', message: `${doc.fromName || 'একজন ব্যবহারকারী'} আপনাকে বন্ধুত্বের অনুরোধ পাঠিয়েছেন।`, link: '/groups?tab=friends' })
  res.status(201).json({ item: doc })
}))

r.post('/requests/:id/accept', wrap(async (req, res) => {
  const uid = req.user.uid
  const q = await col('friendRequests').findOne({ _id: req.params.id, toId: uid, status: 'pending' })
  if (!q) throw notFound('অনুরোধ পাওয়া যায়নি।')
  await withTx(async (session) => {
    await col('friendRequests').updateOne({ _id: q._id }, { $set: { status: 'accepted', respondedAt: new Date() } }, { session })
    await col('friendships').updateOne({ _id: q.pairKey }, { $set: { userIds: [q.fromId, q.toId], status: 'active', since: new Date() }, $unset: { removedAt: '', removedBy: '' } }, { upsert: true, session })
  })
  await notify(q.fromId, { type: 'friend_request', title: 'বন্ধুত্বের অনুরোধ গৃহীত', message: `${q.toName || 'আপনার বন্ধু'} আপনার অনুরোধ গ্রহণ করেছেন।`, link: '/groups?tab=friends' })
  res.json({ ok: true })
}))
r.post('/requests/:id/reject', wrap(async (req, res) => {
  const u = await col('friendRequests').updateOne({ _id: req.params.id, toId: req.user.uid, status: 'pending' }, { $set: { status: 'rejected', respondedAt: new Date() } })
  if (!u.matchedCount) throw notFound('অনুরোধ পাওয়া যায়নি।')
  res.json({ ok: true })
}))
r.delete('/requests/:id', wrap(async (req, res) => {
  const u = await col('friendRequests').updateOne({ _id: req.params.id, fromId: req.user.uid, status: 'pending' }, { $set: { status: 'cancelled', respondedAt: new Date() } })
  if (!u.matchedCount) throw notFound('অনুরোধ পাওয়া যায়নি।')
  res.json({ ok: true })
}))
r.delete('/:userId', wrap(async (req, res) => {
  const key = pairKey(req.user.uid, req.params.userId)
  const u = await col('friendships').updateOne({ _id: key, status: 'active', userIds: req.user.uid }, { $set: { status: 'removed', removedAt: new Date(), removedBy: req.user.uid } })
  if (!u.matchedCount) throw notFound('বন্ধু পাওয়া যায়নি।')
  res.json({ ok: true }) // shared groups, their transactions and settlements are intentionally untouched
}))
export default r
=======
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
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
