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
