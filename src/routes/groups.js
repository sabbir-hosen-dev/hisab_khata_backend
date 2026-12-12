import { Router } from 'express'
import { z } from 'zod'
import { col, withTx } from '../config/db.js'
import { wrap, notFound, forbidden, conflict, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { GROUP_TX_TYPES, buildShares, computeGroupLedger, maxSettlement, r2 } from '../lib/groupLedger.js'
import { amount, clientId, dateStr, httpsUrl, idStr, pageQuery, text, timeStr } from '../lib/schemas.js'
import { logActivity, notify, notifyMany } from '../lib/activity.js'
import { escapeRegex, newCode, newId, pageParams, today } from '../lib/util.js'

const r = Router()
const mid = (gid, uid) => `${gid}_${uid}`
const isAdmin = (m) => m.status === 'active' && ['owner', 'admin'].includes(m.role)
const needAdmin = (req) => { if (!isAdmin(req.member)) throw forbidden('শুধু Owner/Admin এই কাজ করতে পারবেন।') }
const nowTime = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const slimMember = (m) => ({ userId: m.userId, name: m.name, photoURL: m.photoURL || '', role: m.role, status: m.status, joinedAt: m.joinedAt })
const gAct = (req, summary, extra = {}) => col('activities').insertOne({ _id: newId('ACT'), userId: req.user.uid, groupId: req.group?._id || extra.groupId, type: 'group', summary, ...extra, at: new Date() }).catch(() => {})
const activeMembers = (gid, session) => col('groupMembers').find({ groupId: gid, status: 'active' }, { session }).toArray()
// Former members (left/removed) keep READ access to history up to the moment they left; nothing after it.
const untilOf = (m) => (m.status === 'active' ? null : m.leftAt || m.removedAt || new Date(0))
const visible = (req) => { const u = untilOf(req.member); return u ? { createdAt: { $lte: u } } : {} }
const assertRoom = async (g, session) => { if (g.maxMembers && (await col('groupMembers').countDocuments({ groupId: g._id, status: 'active' }, { session })) >= g.maxMembers) throw unprocessable(`এই গ্রুপে সর্বোচ্চ ${g.maxMembers} জন সদস্য থাকতে পারবেন।`, 'GROUP_FULL') }

const CATS = text(40).min(1)
const groupBody = z.object({ name: text(60).min(2, 'গ্রুপের নাম কমপক্ষে ২ অক্ষর'), description: text(200).optional(), image: httpsUrl.optional(), category: CATS.default('friends'), currency: z.string().regex(/^[A-Za-z]{3}$/).transform((s) => s.toUpperCase()).default('BDT') })
const settingsBody = groupBody.partial().extend({ defaultSplit: z.enum(['equal', 'custom', 'percent']).optional(), joinMode: z.enum(['approval', 'direct']).optional(), inviteEnabled: z.boolean().optional(), inviteExpiresAt: z.string().datetime().nullable().optional(), membersCanAdd: z.boolean().optional() }).strict()

r.get('/', wrap(async (req, res) => {
  const mem = await col('groupMembers').find({ userId: req.user.uid, status: { $in: ['active', 'left', 'removed'] } }).toArray()
  const groups = await col('groups').find({ _id: { $in: mem.map((m) => m.groupId) } }).toArray()
  const items = await Promise.all(groups.filter((g) => g.status !== 'deleted' || req.query.include === 'deleted').map(async (g) => {
    const m = mem.find((x) => x.groupId === g._id)
    const until = untilOf(m)
    const [members, txs] = await Promise.all([activeMembers(g._id), col('groupTransactions').find({ groupId: g._id, status: { $ne: 'voided' }, ...(until ? { createdAt: { $lte: until } } : {}) }).toArray()])
    const ledger = computeGroupLedger(txs, members.map((x) => x.userId))
    const me = ledger.members[req.user.uid] || {}
    return { _id: g._id, name: g.name, image: g.image, category: g.category, currency: g.currency, status: g.status, type: g.type || 'group', maxMembers: g.maxMembers || null, myRole: m.role, former: m.status !== 'active', memberCount: members.length, wallet: ledger.wallet.balance, totalExpenses: ledger.totals.expenses, outstanding: ledger.outstanding, lastActivity: txs.reduce((a, t) => (t.createdAt > a ? t.createdAt : a), g.createdAt), me: { deposited: me.deposited || 0, net: me.net || 0, payable: me.payable || 0, receivable: me.receivable || 0 } }
  }))
  items.sort((a, b) => new Date(b.lastActivity) - new Date(a.lastActivity))
  res.json({ items })
}))
r.post('/', validate({ body: groupBody.extend({ initialBalance: z.coerce.number().min(0).max(1e10).optional() }) }), wrap(async (req, res) => {
  const { initialBalance, ...b } = req.body
  const user = await col('users').findOne({ _id: req.user.uid })
  const gid = newId('GRP')
  const now = new Date()
  const group = { _id: gid, ...b, description: b.description || '', image: b.image || '', ownerId: req.user.uid, status: 'active', inviteCode: newCode(), inviteEnabled: true, joinMode: 'approval', inviteExpiresAt: null, defaultSplit: 'equal', membersCanAdd: true, createdAt: now, updatedAt: now }
  await withTx(async (session) => {
    await col('groups').insertOne(group, { session })
    await col('groupMembers').insertOne({ _id: mid(gid, req.user.uid), groupId: gid, userId: req.user.uid, name: user?.fullName || 'Owner', photoURL: user?.photoURL || '', role: 'owner', status: 'active', joinedAt: now }, { session })
    if (initialBalance > 0) await col('groupTransactions').insertOne({ _id: newId('GTX'), groupId: gid, type: 'deposit', memberId: req.user.uid, amount: r2(initialBalance), title: 'প্রাথমিক ব্যালেন্স', description: 'প্রাথমিক ব্যালেন্স', note: '', receiptUrl: '', paymentMethod: 'Cash', transactionDate: today(), transactionTime: nowTime(), status: 'active', history: [], createdBy: req.user.uid, createdAt: now, updatedAt: now }, { session })
  })
  await logActivity(req.user.uid, 'group', `গ্রুপ তৈরি: ${b.name}`, { groupId: gid })
  res.status(201).json({ item: group })
}))

// Join with an invitation code (rate limited in app.js).
r.post('/join', validate({ body: z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,12}$/, 'Invite Code সঠিক নয়') }) }), wrap(async (req, res) => {
  const g = await col('groups').findOne({ inviteCode: req.body.code })
  if (!g || g.inviteEnabled === false || g.status !== 'active' || (g.inviteExpiresAt && new Date(g.inviteExpiresAt) < new Date())) throw notFound('ভুল বা মেয়াদোত্তীর্ণ Invite Code।')
  const uid = req.user.uid
  const cur = await col('groupMembers').findOne({ _id: mid(g._id, uid) })
  if (cur?.status === 'active') throw conflict('আপনি ইতিমধ্যে এই গ্রুপের সদস্য।', 'ALREADY_MEMBER')
  if (cur?.status === 'removed') throw forbidden('আপনাকে এই গ্রুপ থেকে সরানো হয়েছে।')
  await assertRoom(g)
  const user = await col('users').findOne({ _id: uid })
  if (g.joinMode === 'direct') {
    await col('groupMembers').updateOne({ _id: mid(g._id, uid) }, { $set: { groupId: g._id, userId: uid, name: user?.fullName || 'সদস্য', photoURL: user?.photoURL || '', role: 'member', status: 'active', joinedAt: new Date() } }, { upsert: true })
    await notifyMany((await activeMembers(g._id)).map((m) => m.userId).filter((u) => u !== uid), { type: 'member_joined', title: 'নতুন সদস্য', message: `${user?.fullName || 'একজন ব্যবহারকারী'} "${g.name}" গ্রুপে যুক্ত হয়েছেন।`, link: `/groups/${g._id}`, groupId: g._id })
    return res.json({ status: 'joined', groupId: g._id, groupName: g.name })
  }
  const pending = await col('groupJoinRequests').findOne({ groupId: g._id, userId: uid, status: 'pending' })
  if (pending) throw conflict('আপনার অনুরোধ ইতিমধ্যে অপেক্ষমাণ আছে।', 'ALREADY_REQUESTED')
  await col('groupJoinRequests').insertOne({ _id: newId('JR'), groupId: g._id, userId: uid, name: user?.fullName || 'ব্যবহারকারী', photoURL: user?.photoURL || '', status: 'pending', createdAt: new Date() })
  const admins = (await activeMembers(g._id)).filter(isAdmin).map((m) => m.userId)
  await notifyMany(admins, { type: 'join_request', title: 'নতুন Join Request', message: `${user?.fullName || 'একজন ব্যবহারকারী'} "${g.name}" গ্রুপে যুক্ত হতে চান।`, link: `/groups/${g._id}`, groupId: g._id })
  res.status(202).json({ status: 'requested', groupId: g._id, groupName: g.name })
}))
// Two-member group created from an accepted friendship (exactly 2 members, enforced on every join path).
r.post('/pair', validate({ body: z.object({ friendId: idStr, name: text(60).optional(), currency: z.string().regex(/^[A-Za-z]{3}$/).transform((x) => x.toUpperCase()).default('BDT') }) }), wrap(async (req, res) => {
  const uid = req.user.uid
  const { pairKey } = await import('../lib/friends.js')
  if (req.body.friendId === uid) throw unprocessable('নিজের সাথে গ্রুপ করা যায় না।')
  const fr = await col('friendships').findOne({ _id: pairKey(uid, req.body.friendId), status: 'active' })
  if (!fr) throw forbidden('শুধু বন্ধুর সাথে দুই-সদস্যের গ্রুপ তৈরি করা যায়। আগে বন্ধুত্বের অনুরোধ পাঠান।')
  const users = await col('users').find({ _id: { $in: [uid, req.body.friendId] } }).toArray()
  const me = users.find((u) => u._id === uid); const fx = users.find((u) => u._id === req.body.friendId)
  if (!fx) throw notFound('ব্যবহারকারী পাওয়া যায়নি।')
  const gid = newId('GRP')
  const now = new Date()
  const group = { _id: gid, type: 'pair', maxMembers: 2, name: (req.body.name || `${me?.fullName || 'আমি'} ও ${fx.fullName}`).slice(0, 60), description: '', image: '', category: 'friends', currency: req.body.currency, ownerId: uid, status: 'active', inviteCode: newCode(), inviteEnabled: false, joinMode: 'approval', inviteExpiresAt: null, defaultSplit: 'equal', membersCanAdd: true, createdAt: now, updatedAt: now }
  await withTx(async (session) => {
    await col('groups').insertOne(group, { session })
    await col('groupMembers').insertMany([
      { _id: mid(gid, uid), groupId: gid, userId: uid, name: me?.fullName || 'Owner', photoURL: me?.photoURL || '', role: 'owner', status: 'active', joinedAt: now },
      { _id: mid(gid, fx._id), groupId: gid, userId: fx._id, name: fx.fullName, photoURL: fx.photoURL || '', role: 'admin', status: 'active', joinedAt: now },
    ], { session })
  })
  await logActivity(uid, 'group', `দুই-সদস্যের গ্রুপ তৈরি: ${group.name}`, { groupId: gid })
  await notify(fx._id, { type: 'member_joined', title: 'নতুন গ্রুপ', message: `${me?.fullName || 'আপনার বন্ধু'} আপনার সাথে "${group.name}" গ্রুপ তৈরি করেছেন।`, link: `/groups/${gid}`, groupId: gid })
  res.status(201).json({ item: group })
}))
r.get('/my-requests', wrap(async (req, res) => res.json({ items: await col('groupJoinRequests').find({ userId: req.user.uid, status: 'pending' }).toArray() })))

// ---- everything below requires membership of :gid (404 otherwise, so existence is never leaked).
// Former members (left/removed) get READ-ONLY access to the history they legitimately saw; every write needs an ACTIVE membership.
r.use('/:gid', wrap(async (req, _res, next) => {
  const g = await col('groups').findOne({ _id: req.params.gid })
  const m = g && (await col('groupMembers').findOne({ _id: mid(g._id, req.user.uid), status: { $in: ['active', 'left', 'removed'] } }))
  if (!g || !m) throw notFound('গ্রুপ পাওয়া যায়নি।')
  if (m.status !== 'active' && req.method !== 'GET') throw forbidden('আপনি এখন এই গ্রুপের সক্রিয় সদস্য নন; শুধু ইতিহাস দেখা যাবে।')
  req.group = g; req.member = m
  next()
}))

r.get('/:gid', wrap(async (req, res) => {
  const g = req.group
  const members = await col('groupMembers').find({ groupId: g._id }).sort({ joinedAt: 1 }).toArray()
  const admin = isAdmin(req.member)
  const { inviteCode, inviteEnabled, inviteExpiresAt, ...pub } = g
  const requests = admin ? await col('groupJoinRequests').countDocuments({ groupId: g._id, status: 'pending' }) : 0
  res.json({ group: admin ? g : pub, members: members.map(slimMember), me: { userId: req.user.uid, role: req.member.role }, pendingRequests: requests })
}))
r.patch('/:gid', validate({ body: settingsBody }), wrap(async (req, res) => {
  needAdmin(req)
  const b = { ...req.body }
  if (req.member.role !== 'owner') { for (const k of ['joinMode', 'inviteEnabled', 'inviteExpiresAt', 'membersCanAdd', 'currency']) if (k in b) throw forbidden('এই সেটিং শুধু Owner পরিবর্তন করতে পারবেন।') }
  if ('inviteExpiresAt' in b && b.inviteExpiresAt) b.inviteExpiresAt = new Date(b.inviteExpiresAt)
  const item = await col('groups').findOneAndUpdate({ _id: req.group._id }, { $set: { ...b, updatedAt: new Date() } }, { returnDocument: 'after' })
  await gAct(req, 'গ্রুপের সেটিংস পরিবর্তন হয়েছে', { keys: Object.keys(req.body) })
  res.json({ item })
}))
for (const [p, st] of [['archive', 'archived'], ['restore', 'active']]) {
  r.post(`/:gid/${p}`, wrap(async (req, res) => {
    if (req.member.role !== 'owner') throw forbidden('শুধু Owner এটি করতে পারবেন।')
    await col('groups').updateOne({ _id: req.group._id }, { $set: { status: st, updatedAt: new Date(), ...(st === 'active' ? { deletedAt: null } : {}) } })
    await gAct(req, st === 'archived' ? 'গ্রুপ আর্কাইভ হয়েছে' : 'গ্রুপ সক্রিয় হয়েছে')
    res.json({ ok: true })
  }))
}
// "Delete" is a SOFT delete: the group disappears from lists but every transaction, member and settlement is preserved
// (former members can still read their history). The owner can restore it.
r.delete('/:gid', validate({ body: z.object({ confirmName: text(60) }) }), wrap(async (req, res) => {
  if (req.member.role !== 'owner') throw forbidden('শুধু Owner গ্রুপ মুছতে পারবেন।')
  if (req.body.confirmName !== req.group.name) throw unprocessable('নিশ্চিত করতে গ্রুপের নাম ঠিকভাবে লিখুন।', 'CONFIRM_MISMATCH')
  await col('groups').updateOne({ _id: req.group._id }, { $set: { status: 'deleted', deletedAt: new Date(), deletedBy: req.user.uid, updatedAt: new Date() } })
  await gAct(req, 'গ্রুপ মুছে ফেলা হয়েছে (ইতিহাস সংরক্ষিত)')
  res.json({ ok: true })
}))
r.post('/:gid/regenerate-code', wrap(async (req, res) => {
  needAdmin(req)
  const item = await col('groups').findOneAndUpdate({ _id: req.group._id }, { $set: { inviteCode: newCode(), updatedAt: new Date() } }, { returnDocument: 'after' })
  res.json({ inviteCode: item.inviteCode })
}))

// ---- members ----
r.patch('/:gid/members/:uid', validate({ body: z.object({ role: z.enum(['admin', 'member']) }) }), wrap(async (req, res) => {
  if (req.member.role !== 'owner') throw forbidden('শুধু Owner রোল পরিবর্তন করতে পারবেন।')
  const t = await col('groupMembers').findOne({ _id: mid(req.group._id, req.params.uid), status: 'active' })
  if (!t || t.role === 'owner') throw notFound('সদস্য পাওয়া যায়নি।')
  await col('groupMembers').updateOne({ _id: t._id }, { $set: { role: req.body.role } })
  await gAct(req, `${t.name}-এর রোল ${req.body.role} করা হয়েছে`)
  res.json({ ok: true })
}))
r.post('/:gid/transfer-owner', validate({ body: z.object({ userId: idStr }) }), wrap(async (req, res) => {
  if (req.member.role !== 'owner') throw forbidden('শুধু Owner মালিকানা হস্তান্তর করতে পারবেন।')
  const t = await col('groupMembers').findOne({ _id: mid(req.group._id, req.body.userId), status: 'active' })
  if (!t || t.userId === req.user.uid) throw unprocessable('সঠিক সদস্য নির্বাচন করুন।')
  await withTx(async (s) => { await col('groupMembers').updateOne({ _id: t._id }, { $set: { role: 'owner' } }, { session: s }); await col('groupMembers').updateOne({ _id: req.member._id }, { $set: { role: 'admin' } }, { session: s }); await col('groups').updateOne({ _id: req.group._id }, { $set: { ownerId: t.userId } }, { session: s }) })
  await gAct(req, `মালিকানা ${t.name}-কে হস্তান্তর করা হয়েছে`)
  res.json({ ok: true })
}))
r.delete('/:gid/members/:uid', wrap(async (req, res) => {
  needAdmin(req)
  const t = await col('groupMembers').findOne({ _id: mid(req.group._id, req.params.uid), status: 'active' })
  if (!t || t.role === 'owner' || t.userId === req.user.uid) throw unprocessable('এই সদস্যকে সরানো যাবে না।')
  if (t.role === 'admin' && req.member.role !== 'owner') throw forbidden('Admin-কে শুধু Owner সরাতে পারবেন।')
  await col('groupMembers').updateOne({ _id: t._id }, { $set: { status: 'removed', removedAt: new Date(), removedBy: req.user.uid } }) // history is kept
  await gAct(req, `${t.name}-কে গ্রুপ থেকে সরানো হয়েছে`)
  res.json({ ok: true })
}))
r.post('/:gid/leave', wrap(async (req, res) => {
  if (req.member.role === 'owner') throw unprocessable('Owner গ্রুপ ছাড়তে পারবেন না। আগে মালিকানা হস্তান্তর করুন।', 'OWNER_CANNOT_LEAVE')
  await col('groupMembers').updateOne({ _id: req.member._id }, { $set: { status: 'left', leftAt: new Date() } })
  await gAct(req, `${req.member.name} গ্রুপ ছেড়েছেন`)
  res.json({ ok: true })
}))
r.get('/:gid/requests', wrap(async (req, res) => { needAdmin(req); res.json({ items: await col('groupJoinRequests').find({ groupId: req.group._id, status: 'pending' }).sort({ createdAt: 1 }).toArray() }) }))
for (const [p, approve] of [['approve', true], ['reject', false]]) {
  r.post(`/:gid/requests/:rid/${p}`, wrap(async (req, res) => {
    needAdmin(req)
    const jr = await col('groupJoinRequests').findOne({ _id: req.params.rid, groupId: req.group._id, status: 'pending' })
    if (!jr) throw notFound('অনুরোধ পাওয়া যায়নি।')
    if (approve) await assertRoom(req.group)
    await withTx(async (s) => {
      if (approve) await col('groupMembers').updateOne({ _id: mid(jr.groupId, jr.userId) }, { $set: { groupId: jr.groupId, userId: jr.userId, name: jr.name, photoURL: jr.photoURL || '', role: 'member', status: 'active', joinedAt: new Date() } }, { upsert: true, session: s })
      await col('groupJoinRequests').updateOne({ _id: jr._id }, { $set: { status: approve ? 'approved' : 'rejected', reviewedBy: req.user.uid, reviewedAt: new Date() } }, { session: s })
    })
    await gAct(req, `${jr.name}-এর Join Request ${approve ? 'গৃহীত' : 'প্রত্যাখ্যাত'}`)
    await notify(jr.userId, { type: 'join_request', title: approve ? 'Join Request গৃহীত' : 'Join Request প্রত্যাখ্যাত', message: `"${req.group.name}" গ্রুপে আপনার অনুরোধ ${approve ? 'গ্রহণ করা হয়েছে।' : 'গ্রহণ করা হয়নি।'}`, link: `/groups/${req.group._id}`, groupId: req.group._id })
    res.json({ ok: true })
  }))
}

// ---- transactions ----
const txBody = z.object({
  clientId: clientId.optional(), type: z.enum(GROUP_TX_TYPES), amount, transactionDate: dateStr.default(today()), transactionTime: timeStr.default('00:00'),
  title: text(100).optional(), description: text(200).optional(), note: text(500).optional(), receiptUrl: httpsUrl.optional(), paymentMethod: text(30).optional(),
  categoryId: text(60).optional(), categoryName: text(60).optional(), memberId: idStr.optional(), paidBy: idStr.optional(), payerId: idStr.optional(), receiverId: idStr.optional(),
  paymentSource: z.enum(['wallet', 'pocket']).optional(), participants: z.array(idStr).max(100).optional(), splitMode: z.enum(['equal', 'custom', 'percent']).optional(),
  values: z.record(z.string().max(100), z.coerce.number().min(0).max(1e10)).optional(), direction: z.enum(['plus', 'minus']).optional(), refOf: idStr.optional(),
})

async function buildTx(req, b, excludeId, session) {
  const members = await activeMembers(req.group._id, session)
  const active = new Set(members.map((m) => m.userId))
  const txs = await col('groupTransactions').find({ groupId: req.group._id, status: { $ne: 'voided' }, ...(excludeId ? { _id: { $ne: excludeId } } : {}) }, { session }).toArray()
  const ledger = computeGroupLedger(txs, [...active])
  const need = (u, label) => { if (!u || !active.has(u)) throw unprocessable(`${label} সক্রিয় সদস্য হতে হবে।`, 'INVALID_MEMBER') }
  const doc = { type: b.type, amount: b.amount, transactionDate: b.transactionDate, transactionTime: b.transactionTime, title: b.title || '', description: b.description || b.title || '', note: b.note || '', receiptUrl: b.receiptUrl || '', paymentMethod: b.paymentMethod || 'Cash', categoryId: b.categoryId || '', categoryName: b.categoryName || '' }
  const split = () => {
    const parts = [...new Set(b.participants || [])]
    if (!parts.length) throw unprocessable('সদস্য নির্বাচন করুন।', 'NO_PARTICIPANTS')
    parts.forEach((u) => need(u, 'অংশগ্রহণকারী'))
    try { return { splitMode: b.splitMode || 'equal', participants: parts, shares: buildShares(b.amount, b.splitMode || 'equal', parts, b.values || {}) } } catch (e) {
      throw unprocessable(e.message === 'PERCENT_TOTAL' ? 'শতকরা হারের যোগফল ১০০% হতে হবে।' : 'খরচের ভাগের পরিমাণ মিলছে না।', e.message)
    }
  }
  switch (b.type) {
    case 'deposit': need(b.memberId, 'জমাদাতা'); doc.memberId = b.memberId; break
    case 'withdrawal': need(b.memberId, 'উত্তোলনকারী'); if (b.amount > ledger.wallet.balance + 0.001) throw unprocessable('পর্যাপ্ত ওয়ালেট ব্যালেন্স নেই।', 'INSUFFICIENT_WALLET'); doc.memberId = b.memberId; break
    case 'expense': {
      if (!b.title) throw unprocessable('খরচের শিরোনাম দিন।', 'TITLE_REQUIRED')
      doc.paymentSource = b.paymentSource || 'wallet'
      if (doc.paymentSource === 'pocket') { need(b.paidBy, 'যিনি পরিশোধ করেছেন'); doc.paidBy = b.paidBy } else if (b.amount > ledger.wallet.balance + 0.001) throw unprocessable('পর্যাপ্ত ওয়ালেট ব্যালেন্স নেই।', 'INSUFFICIENT_WALLET')
      Object.assign(doc, split()); break
    }
    case 'refund': Object.assign(doc, split()); doc.refOf = b.refOf || ''; break
    case 'settlement': {
      need(b.payerId, 'পরিশোধকারী'); need(b.receiverId, 'গ্রহণকারী')
      if (b.payerId === b.receiverId) throw unprocessable('ভিন্ন সদস্য নির্বাচন করুন।', 'SAME_MEMBER')
      const max = maxSettlement(ledger, b.payerId, b.receiverId)
      if (b.amount > max + 0.001) throw unprocessable(`বকেয়ার (${max}) চেয়ে বেশি পরিশোধ করা যাবে না।`, 'OVER_SETTLEMENT')
      doc.payerId = b.payerId; doc.receiverId = b.receiverId; break
    }
    case 'adjustment': {
      if (!isAdmin(req.member)) throw forbidden('Adjustment শুধু Owner/Admin করতে পারবেন।')
      need(b.memberId, 'সদস্য'); if (!b.description) throw unprocessable('Adjustment-এর কারণ লিখুন।', 'REASON_REQUIRED')
      doc.memberId = b.memberId; doc.direction = b.direction || 'plus'; break
    }
    default: break
  }
  return doc
}
// Every ledger write bumps a counter on the group document inside a transaction, so concurrent writers are serialized
// (one aborts + retries) and wallet / settlement limits can never be overspent by a race.
const lockGroup = (gid, session) => col('groups').updateOne({ _id: gid }, { $inc: { ledgerSeq: 1 } }, { session })
const canAdd = (req) => { if (req.group.status !== 'active') throw unprocessable('আর্কাইভ করা গ্রুপে নতুন লেনদেন যোগ করা যায় না।', 'ARCHIVED'); if (req.group.membersCanAdd === false && !isAdmin(req.member)) throw forbidden('এই গ্রুপে শুধু Admin লেনদেন যোগ করতে পারেন।') }

const listQ = z.object({ type: z.enum(GROUP_TX_TYPES).optional(), memberId: z.string().max(100).optional(), category: z.string().max(60).optional(), from: dateStr.optional(), to: dateStr.optional(), q: text(60).optional(), status: z.enum(['active', 'voided']).optional(), sort: z.enum(['new', 'old', 'high', 'low']).optional(), ...pageQuery })
const SORT = { new: { transactionDate: -1, transactionTime: -1, createdAt: -1 }, old: { transactionDate: 1, transactionTime: 1, createdAt: 1 }, high: { amount: -1 }, low: { amount: 1 } }
r.get('/:gid/transactions', validate({ query: listQ }), wrap(async (req, res) => {
  const q = req.query
  const and = [{ groupId: req.group._id }, { status: q.status || 'active' }, visible(req)]
  if (q.type) and.push({ type: q.type })
  if (q.category) and.push({ categoryName: q.category })
  if (q.memberId) and.push({ $or: [{ memberId: q.memberId }, { paidBy: q.memberId }, { payerId: q.memberId }, { receiverId: q.memberId }, { [`shares.${q.memberId.replace(/[.$]/g, '')}`]: { $exists: true } }] })
  if (q.from || q.to) and.push({ transactionDate: { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) } })
  if (q.q) { const rx = new RegExp(escapeRegex(q.q), 'i'); and.push({ $or: [{ title: rx }, { description: rx }, { note: rx }, { categoryName: rx }, ...(Number.isFinite(Number(q.q)) ? [{ amount: Number(q.q) }] : [])] }) }
  const { limit, skip } = pageParams(q)
  const [items, total] = await Promise.all([col('groupTransactions').find({ $and: and }).sort(SORT[q.sort || 'new']).skip(skip).limit(limit).toArray(), col('groupTransactions').countDocuments({ $and: and })])
  res.json({ items, total })
}))
r.post('/:gid/transactions', validate({ body: txBody }), wrap(async (req, res) => {
  canAdd(req)
  const _id = req.body.clientId || newId('GTX')
  let full
  let doc
  await withTx(async (session) => {
    await lockGroup(req.group._id, session)
    doc = await buildTx(req, req.body, undefined, session)
    full = { _id, groupId: req.group._id, ...doc, status: 'active', history: [], createdBy: req.user.uid, createdAt: new Date(), updatedAt: new Date() }
    await col('groupTransactions').insertOne(full, { session }) // duplicate clientId -> 409
  })
  await gAct(req, `${doc.type} ${doc.amount} — ${doc.description || doc.title}`, { refId: _id })
  const others = (await activeMembers(req.group._id)).map((m) => m.userId).filter((u) => u !== req.user.uid)
  await notifyMany(others, { type: doc.type === 'settlement' ? 'group_settlement' : 'group_activity', title: 'গ্রুপে নতুন লেনদেন', message: `"${req.group.name}": ${doc.description || doc.title || doc.type}`, link: `/groups/${req.group._id}`, groupId: req.group._id })
  res.status(201).json({ item: full })
}))
// Edit (Owner/Admin). The previous version is kept in `history` for audit; balances are recomputed from the ledger.
r.put('/:gid/transactions/:tid', validate({ body: txBody.omit({ clientId: true }) }), wrap(async (req, res) => {
  needAdmin(req)
  if (req.group.status !== 'active') throw unprocessable('আর্কাইভ করা গ্রুপে পরিবর্তন করা যায় না।', 'ARCHIVED')
  const cur = await col('groupTransactions').findOne({ _id: req.params.tid, groupId: req.group._id, status: 'active' })
  if (!cur) throw notFound()
  if (cur.type !== req.body.type) throw unprocessable('লেনদেনের ধরন পরিবর্তন করা যায় না।', 'TYPE_LOCKED')
  const { history, ...before } = cur
  let doc
  let item
  await withTx(async (session) => {
    await lockGroup(req.group._id, session)
    doc = await buildTx(req, req.body, cur._id, session)
    item = await col('groupTransactions').findOneAndUpdate({ _id: cur._id, status: 'active' }, { $set: { ...doc, updatedAt: new Date() }, ...(doc.shares ? {} : { $unset: { shares: '' } }), $push: { history: { at: new Date(), by: req.user.uid, action: 'edit', before } } }, { returnDocument: 'after', session })
  })
  if (!item) throw notFound()
  await gAct(req, `লেনদেন সম্পাদনা: ${doc.description || doc.title}`, { refId: cur._id })
  res.json({ item })
}))
r.delete('/:gid/transactions/:tid', validate({ body: z.object({ reason: text(200).min(3, 'কারণ লিখুন') }) }), wrap(async (req, res) => {
  needAdmin(req)
  if (req.group.status !== 'active') throw unprocessable('আর্কাইভ করা গ্রুপে পরিবর্তন করা যায় না।', 'ARCHIVED')
  const cur = await col('groupTransactions').findOne({ _id: req.params.tid, groupId: req.group._id, status: 'active' })
  if (!cur) throw notFound()
  // Voiding keeps the record forever (audit) and removes its effect from every balance.
  await col('groupTransactions').updateOne({ _id: cur._id }, { $set: { status: 'voided', voidedAt: new Date(), voidedBy: req.user.uid, voidReason: req.body.reason, updatedAt: new Date() }, $push: { history: { at: new Date(), by: req.user.uid, action: 'void', reason: req.body.reason } } })
  await gAct(req, `লেনদেন বাতিল (${cur.type} ${cur.amount}): ${req.body.reason}`, { refId: cur._id })
  res.json({ ok: true })
}))

// ---- balances & reports ----
r.get('/:gid/summary', wrap(async (req, res) => {
  const [members, txs] = await Promise.all([col('groupMembers').find({ groupId: req.group._id }).toArray(), col('groupTransactions').find({ groupId: req.group._id, status: { $ne: 'voided' }, ...visible(req) }).toArray()])
  const ledger = computeGroupLedger(txs, members.filter((m) => m.status === 'active').map((m) => m.userId))
  res.json({ ...ledger, nameOf: Object.fromEntries(members.map((m) => [m.userId, m.name])), memberList: members.map(slimMember), count: txs.length })
}))
r.get('/:gid/report', validate({ query: z.object({ from: dateStr.optional(), to: dateStr.optional(), group: z.enum(['day', 'month', 'year']).default('month') }) }), wrap(async (req, res) => {
  const { from, to, group } = req.query
  const m = { groupId: req.group._id, status: { $ne: 'voided' }, ...visible(req), ...(from || to ? { transactionDate: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } } : {}) }
  const txs = await col('groupTransactions').find(m).toArray()
  const len = { day: 10, month: 7, year: 4 }[group]
  const series = {}; const cats = {}; const contrib = {}; const shares = {}
  for (const t of txs) {
    const k = t.transactionDate.slice(0, len)
    const s = (series[k] ||= { key: k, deposits: 0, expenses: 0, settlements: 0 })
    if (t.type === 'deposit') { s.deposits = r2(s.deposits + t.amount); contrib[t.memberId] = r2((contrib[t.memberId] || 0) + t.amount) }
    if (t.type === 'expense') { s.expenses = r2(s.expenses + t.amount); const c = t.categoryName || 'অন্যান্য'; cats[c] = r2((cats[c] || 0) + t.amount); for (const [u, v] of Object.entries(t.shares || {})) shares[u] = r2((shares[u] || 0) + v) }
    if (t.type === 'settlement') s.settlements = r2(s.settlements + t.amount)
  }
  res.json({ series: Object.values(series).sort((a, b) => a.key.localeCompare(b.key)), byCategory: Object.entries(cats).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value), contributions: contrib, expenseShares: shares })
}))
r.get('/:gid/activity', wrap(async (req, res) => {
  if (!isAdmin(req.member)) throw forbidden('শুধু Owner/Admin কার্যকলাপের ইতিহাস দেখতে পারবেন।')
  res.json({ items: await col('activities').find({ groupId: req.group._id }).sort({ at: -1 }).limit(100).toArray() })
}))
export default r
