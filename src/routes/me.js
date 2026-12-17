import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { firebaseAuth } from '../config/firebase.js'
import { wrap, ApiError } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { DEFAULT_SETTINGS, mergeSettings, settingsPatchSchema } from '../lib/settings.js'
import { clean, escapeRegex, flatten, pageParams } from '../lib/util.js'
import { logActivity, notify } from '../lib/activity.js'
import { ensureDefaultAccount } from '../lib/personal.js'
import { RANGE_QUERY, httpsUrl, text } from '../lib/schemas.js'
import { buildUserUpsert } from '../lib/userSync.js'

const r = Router()
const USER_COLLECTIONS = ['accounts', 'transactions', 'categories', 'debts', 'debtPayments', 'budgets', 'goals', 'recurring', 'kitabLedgers', 'kitabTransactions', 'notifications', 'activities', 'sessions', 'feedback', 'groupJoinRequests']

// Bootstrap / profile sync: creates (or safely refreshes) the profile. Identity comes from the verified token only.
async function bootstrap(req, res, fullName) {
  const { filter, update } = buildUserUpsert(req.user, fullName)
  const run = () => col('users').findOneAndUpdate(filter, update, { upsert: true, returnDocument: 'after' })
  let user
  try { user = await run() } catch (e) { if (e?.code === 11000) user = await run(); else throw e } // two first-time requests racing on the same uid
  await ensureDefaultAccount(req.user.uid)
  const s = await col('settings').findOne({ _id: req.user.uid })
  res.json({ user: { ...user, emailVerified: req.user.emailVerified, provider: req.user.provider }, settings: mergeSettings(s), recent: s?._recent || [] })
}
r.get('/', wrap((req, res) => bootstrap(req, res)))
// Called right after sign-up / sign-in. Idempotent: success means the MongoDB profile + default account exist.
r.post('/sync', validate({ body: z.object({ fullName: text(80).min(2, 'নাম কমপক্ষে ২ অক্ষর').optional() }).strict() }), wrap((req, res) => bootstrap(req, res, req.body.fullName)))

r.patch('/', validate({ body: z.object({ fullName: text(80).min(2, 'নাম কমপক্ষে ২ অক্ষর').optional(), phone: text(20).regex(/^[0-9+\-\s]*$/, 'ফোন নম্বর সঠিক নয়').optional(), photoURL: httpsUrl.optional() }).strict() }), wrap(async (req, res) => {
  const user = await col('users').findOneAndUpdate({ _id: req.user.uid }, { $set: clean({ ...req.body, updatedAt: new Date() }) }, { returnDocument: 'after' })
  await logActivity(req.user.uid, 'profile', 'প্রোফাইল আপডেট হয়েছে', { keys: Object.keys(req.body) })
  res.json({ user })
}))

r.get('/settings', wrap(async (req, res) => {
  const s = await col('settings').findOne({ _id: req.user.uid })
  res.json({ settings: mergeSettings(s), recent: s?._recent || [] })
}))
r.put('/settings', validate({ body: settingsPatchSchema }), wrap(async (req, res) => {
  const flat = flatten(req.body)
  const keys = Object.keys(flat)
  if (!keys.length) throw new ApiError(400, 'NO_CHANGE', 'কোনো তথ্য পরিবর্তন করা হয়নি।')
  const at = new Date()
  const s = await col('settings').findOneAndUpdate(
    { _id: req.user.uid },
    { $set: { ...flat, updatedAt: at }, $push: { _recent: { $each: keys.map((k) => ({ key: k, at })), $slice: -12 } } },
    { upsert: true, returnDocument: 'after' },
  )
  await logActivity(req.user.uid, 'settings', 'সেটিংস পরিবর্তন হয়েছে', { keys })
  res.json({ settings: mergeSettings(s), recent: s._recent || [] })
}))
// Reset one section (?section=appearance) or everything (?section=all) to defaults.
r.delete('/settings', validate({ query: z.object({ section: z.enum(['all', ...Object.keys(DEFAULT_SETTINGS)]) }) }), wrap(async (req, res) => {
  const { section } = req.query
  if (section === 'all') await col('settings').deleteOne({ _id: req.user.uid })
  else await col('settings').updateOne({ _id: req.user.uid }, { $unset: { [section]: '' } })
  await logActivity(req.user.uid, 'settings', section === 'all' ? 'সব সেটিংস রিসেট হয়েছে' : `${section} সেটিংস রিসেট হয়েছে`)
  const s = await col('settings').findOne({ _id: req.user.uid })
  res.json({ settings: mergeSettings(s), recent: s?._recent || [] })
}))

// Device/session heartbeat (one record per browser). Never stores tokens.
r.post('/session', validate({ body: z.object({ deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), label: text(200).optional(), platform: text(60).optional() }) }), wrap(async (req, res) => {
  const now = new Date()
  const prev = await col('sessions').findOneAndUpdate({ userId: req.user.uid, deviceId: req.body.deviceId }, { $set: { label: req.body.label || '', platform: req.body.platform || '', lastSeenAt: now, ip: req.ip }, $setOnInsert: { firstSeenAt: now } }, { upsert: true, returnDocument: 'before' })
  if (!prev || now - new Date(prev.lastSeenAt) > 6 * 3600 * 1000) await logActivity(req.user.uid, 'login', 'লগইন / সেশন শুরু', { device: req.body.label || '', ip: req.ip })
  res.json({ ok: true })
}))
r.get('/sessions', wrap(async (req, res) => res.json({ items: await col('sessions').find({ userId: req.user.uid }).sort({ lastSeenAt: -1 }).limit(20).toArray() })))
r.delete('/sessions/:deviceId', wrap(async (req, res) => { await col('sessions').deleteOne({ userId: req.user.uid, deviceId: req.params.deviceId }); res.json({ ok: true }) }))
// Revokes ALL refresh tokens (every device must sign in again, including this one).
r.post('/revoke-sessions', wrap(async (req, res) => {
  await firebaseAuth().revokeRefreshTokens(req.user.uid)
  await col('sessions').deleteMany({ userId: req.user.uid })
  await logActivity(req.user.uid, 'security', 'সব ডিভাইস থেকে লগআউট করা হয়েছে')
  await notify(req.user.uid, { type: 'security', title: 'নিরাপত্তা', message: 'সব ডিভাইস থেকে সাইন আউট করা হয়েছে।' })
  res.json({ ok: true })
}))

r.get('/activity', validate({ query: z.object({ ...RANGE_QUERY, q: text(60).optional(), type: z.enum(['profile', 'settings', 'login', 'backup', 'export', 'security']).optional(), page: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }) }), wrap(async (req, res) => {
  const { from, to, q, type } = req.query
  const m = { userId: req.user.uid }
  if (type) m.type = type
  if (from || to) m.at = { ...(from ? { $gte: new Date(`${from}T00:00:00`) } : {}), ...(to ? { $lte: new Date(`${to}T23:59:59`) } : {}) }
  if (q) m.summary = new RegExp(escapeRegex(q), 'i')
  const { limit, skip } = pageParams(req.query)
  const [items, total] = await Promise.all([col('activities').find(m).sort({ at: -1 }).skip(skip).limit(limit).toArray(), col('activities').countDocuments(m)])
  res.json({ items, total })
}))

r.get('/storage', wrap(async (req, res) => {
  const userId = req.user.uid
  const names = ['transactions', 'accounts', 'debts', 'budgets', 'goals', 'recurring', 'kitabLedgers', 'kitabTransactions', 'categories']
  const counts = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await col(n).countDocuments({ userId })])))
  counts.groups = await col('groupMembers').countDocuments({ userId, status: 'active' })
  const s = await col('settings').findOne({ _id: userId }, { projection: { backup: 1 } })
  res.json({ counts, backup: s?.backup || DEFAULT_SETTINGS.backup })
}))

r.post('/feedback', validate({ body: z.object({ type: z.enum(['feedback', 'problem']), message: text(2000).min(5, 'কমপক্ষে ৫ অক্ষর লিখুন'), page: text(100).optional() }) }), wrap(async (req, res) => {
  await col('feedback').insertOne({ userId: req.user.uid, email: req.user.email, ...req.body, createdAt: new Date() })
  res.status(201).json({ ok: true })
}))

// Account deletion: needs a recent sign-in (re-authentication) and an explicit confirmation word.
r.delete('/', validate({ body: z.object({ confirm: z.literal('DELETE') }) }), wrap(async (req, res) => {
  const uid = req.user.uid
  if (!req.user.authTime || Date.now() / 1000 - req.user.authTime > 300) throw new ApiError(403, 'REAUTH_REQUIRED', 'নিরাপত্তার জন্য আবার পাসওয়ার্ড দিয়ে লগইন নিশ্চিত করুন।')
  const mems = await col('groupMembers').find({ userId: uid, status: 'active' }).toArray()
  for (const m of mems) {
    if (m.role === 'owner' && (await col('groupMembers').countDocuments({ groupId: m.groupId, status: 'active', userId: { $ne: uid } })) > 0) throw new ApiError(409, 'OWNER_BLOCK', 'আপনি কোনো গ্রুপের Owner। আগে মালিকানা হস্তান্তর করুন বা গ্রুপ আর্কাইভ করুন।')
  }
  for (const m of mems) {
    await col('groupMembers').updateOne({ _id: m._id }, { $set: { status: 'left', leftAt: new Date() } })
    if (m.role === 'owner') await col('groups').updateOne({ _id: m.groupId }, { $set: { status: 'archived', updatedAt: new Date() } })
  }
  for (const c of USER_COLLECTIONS) await col(c).deleteMany({ userId: uid })
  await col('friendRequests').deleteMany({ $or: [{ fromId: uid }, { toId: uid }] })
  await col('friendships').updateMany({ userIds: uid, status: 'active' }, { $set: { status: 'removed', removedAt: new Date(), removedBy: uid } })
  await col('settings').deleteOne({ _id: uid })
  await col('users').deleteOne({ _id: uid })
  try { await firebaseAuth().deleteUser(uid) } catch { /* already removed */ }
  res.json({ ok: true })
}))
export default r
