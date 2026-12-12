import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, notFound, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { TX_SORT, buildTxMatch, checkBudgetAlerts } from '../lib/personal.js'
import { amount, clientId, dateStr, httpsUrl, idStr, pageQuery, text, timeStr } from '../lib/schemas.js'
import { clean, newId, pageParams, round2, today } from '../lib/util.js'

const r = Router()
const body = z.object({
  clientId: clientId.optional(), type: z.enum(['income', 'expense']), amount, accountId: idStr, categoryId: idStr, categoryName: text(60).min(1),
  description: text(200).optional(), note: text(500).optional(), date: dateStr, time: timeStr.optional(), paymentMethod: text(30).default('Cash'),
  reference: text(80).optional(), receiptUrl: httpsUrl.optional(),
})
const patch = body.omit({ clientId: true, type: true }).partial().strict()
const listQuery = z.object({
  from: dateStr.optional(), to: dateStr.optional(), type: z.enum(['income', 'expense', 'transfer']).optional(), accountId: z.string().max(100).optional(), categoryId: z.string().max(100).optional(),
  category: z.string().max(60).optional(), paymentMethod: z.string().max(30).optional(), min: z.coerce.number().min(0).optional(), max: z.coerce.number().min(0).optional(),
  q: z.string().trim().max(60).optional(), status: z.enum(['active', 'deleted']).optional(), sort: z.enum(['new', 'old', 'high', 'low']).optional(), ...pageQuery,
})
const assertAccount = async (userId, id) => { if (!(await col('accounts').findOne({ _id: id, userId, isArchived: { $ne: true } }, { projection: { _id: 1 } }))) throw unprocessable('অ্যাকাউন্ট পাওয়া যায়নি বা আর্কাইভ করা।') }
const snap = (t) => ({ amount: t.amount, accountId: t.accountId, categoryId: t.categoryId, categoryName: t.categoryName, description: t.description, note: t.note, date: t.date, time: t.time, paymentMethod: t.paymentMethod, reference: t.reference, receiptUrl: t.receiptUrl })

r.get('/', validate({ query: listQuery }), wrap(async (req, res) => {
  const userId = req.user.uid
  const match = buildTxMatch(userId, req.query)
  const { limit, skip } = pageParams(req.query)
  const [items, agg] = await Promise.all([
    col('transactions').find(match).sort(TX_SORT[req.query.sort || 'new']).skip(skip).limit(limit).toArray(),
    col('transactions').aggregate([{ $match: match }, { $group: { _id: '$type', sum: { $sum: '$amount' }, n: { $sum: 1 } } }]).toArray(),
  ])
  const g = (t) => agg.find((x) => x._id === t) || { sum: 0, n: 0 }
  res.json({ items, total: agg.reduce((s, x) => s + x.n, 0), totals: { income: round2(g('income').sum), expense: round2(g('expense').sum), transfer: round2(g('transfer').sum) }, page: Math.floor(skip / limit) + 1, limit })
}))
r.get('/:id', wrap(async (req, res) => {
  const item = await col('transactions').findOne({ _id: req.params.id, userId: req.user.uid })
  if (!item) throw notFound()
  res.json({ item })
}))
r.post('/', validate({ body }), wrap(async (req, res) => {
  const b = req.body
  const userId = req.user.uid
  await assertAccount(userId, b.accountId)
  const doc = { _id: b.clientId || newId(b.type === 'income' ? 'INC' : 'EXP'), userId, type: b.type, amount: b.amount, accountId: b.accountId, toAccountId: null, categoryId: b.categoryId, categoryName: b.categoryName, description: b.description || b.categoryName, note: b.note || '', date: b.date, time: b.time || '00:00', paymentMethod: b.paymentMethod, reference: b.reference || '', receiptUrl: b.receiptUrl || '', status: 'active', history: [], createdAt: new Date(), updatedAt: new Date() }
  await col('transactions').insertOne(doc) // duplicate _id (same clientId) -> 409 DUPLICATE
  if (b.type === 'expense') checkBudgetAlerts(userId, b.date).catch(() => {})
  res.status(201).json({ item: doc })
}))
r.patch('/:id', validate({ body: patch }), wrap(async (req, res) => {
  const userId = req.user.uid
  const cur = await col('transactions').findOne({ _id: req.params.id, userId, status: 'active' })
  if (!cur) throw notFound()
  if (req.body.accountId) await assertAccount(userId, req.body.accountId)
  const next = clean({ ...req.body })
  if (cur.type === 'transfer') { delete next.categoryId; delete next.categoryName }
  const item = await col('transactions').findOneAndUpdate({ _id: cur._id, userId }, { $set: { ...next, updatedAt: new Date() }, $push: { history: { at: new Date(), before: snap(cur) } } }, { returnDocument: 'after' })
  if (item.type === 'expense') checkBudgetAlerts(userId, item.date).catch(() => {})
  res.json({ item })
}))
// Soft delete (Trash). Balances are derived, so the financial impact is reversed automatically.
r.delete('/:id', validate({ query: z.object({ permanent: z.enum(['true', 'false']).optional() }) }), wrap(async (req, res) => {
  const userId = req.user.uid
  if (req.query.permanent === 'true') {
    const d = await col('transactions').deleteOne({ _id: req.params.id, userId, status: 'deleted' })
    if (!d.deletedCount) throw unprocessable('শুধু ট্র্যাশের লেনদেন স্থায়ীভাবে মুছা যায়।')
    return res.json({ ok: true })
  }
  const u = await col('transactions').updateOne({ _id: req.params.id, userId, status: 'active' }, { $set: { status: 'deleted', deletedAt: new Date(), updatedAt: new Date() } })
  if (!u.matchedCount) throw notFound()
  res.json({ ok: true })
}))
r.post('/:id/restore', wrap(async (req, res) => {
  const u = await col('transactions').updateOne({ _id: req.params.id, userId: req.user.uid, status: 'deleted' }, { $set: { status: 'active', deletedAt: null, updatedAt: new Date() } })
  if (!u.matchedCount) throw notFound()
  res.json({ ok: true })
}))
r.post('/:id/duplicate', wrap(async (req, res) => {
  const cur = await col('transactions').findOne({ _id: req.params.id, userId: req.user.uid })
  if (!cur) throw notFound()
  const now = new Date()
  const { _id, history, deletedAt, ...rest } = cur
  const doc = { ...rest, _id: newId(cur.type === 'income' ? 'INC' : cur.type === 'transfer' ? 'TRF' : 'EXP'), status: 'active', date: today(), time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, history: [], createdAt: now, updatedAt: now }
  await col('transactions').insertOne(doc)
  res.status(201).json({ item: doc })
}))
export default r
