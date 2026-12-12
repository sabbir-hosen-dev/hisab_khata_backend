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
