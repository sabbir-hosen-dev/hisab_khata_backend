import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, notFound, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { accountBalances } from '../lib/personal.js'
import { amount, clientId, dateStr, idStr, money0, text, timeStr } from '../lib/schemas.js'
import { newId, round2, today } from '../lib/util.js'

const r = Router()
const TYPES = ['cash', 'bank', 'bkash', 'nagad', 'rocket', 'wallet', 'custom']
const base = z.object({ name: text(60).min(1, 'অ্যাকাউন্টের নাম দিন'), type: z.enum(TYPES), typeLabel: text(40).optional(), openingBalance: money0.optional() })

r.get('/', wrap(async (req, res) => {
  const list = await col('accounts').find({ userId: req.user.uid }).sort({ createdAt: 1 }).toArray()
  const items = await accountBalances(req.user.uid, list)
  res.json({ items, totalBalance: round2(items.filter((a) => !a.isArchived).reduce((s, a) => s + a.currentBalance, 0)) })
}))
r.post('/', validate({ body: base }), wrap(async (req, res) => {
  const doc = { _id: newId('ACC'), userId: req.user.uid, ...req.body, typeLabel: req.body.type === 'custom' ? req.body.typeLabel || '' : '', openingBalance: req.body.openingBalance || 0, isArchived: false, isDefault: false, createdAt: new Date(), updatedAt: new Date() }
  await col('accounts').insertOne(doc)
  res.status(201).json({ item: doc })
}))
// NOTE: static routes (/transfer) are declared before '/:id' routes.
r.post('/transfer', validate({ body: z.object({ clientId: clientId.optional(), fromAccountId: idStr, toAccountId: idStr, amount, date: dateStr.default(today()), time: timeStr.default('00:00'), note: text(200).optional() }) }), wrap(async (req, res) => {
  const b = req.body
  if (b.fromAccountId === b.toAccountId) throw unprocessable('একই অ্যাকাউন্টে ট্রান্সফার করা যাবে না।')
  const accs = await col('accounts').find({ _id: { $in: [b.fromAccountId, b.toAccountId] }, userId: req.user.uid, isArchived: { $ne: true } }).toArray()
  if (accs.length !== 2) throw unprocessable('অ্যাকাউন্ট পাওয়া যায়নি।')
  const name = (id) => accs.find((a) => a._id === id).name
  const doc = { _id: b.clientId || newId('TRF'), userId: req.user.uid, type: 'transfer', amount: b.amount, accountId: b.fromAccountId, toAccountId: b.toAccountId, categoryId: 'transfer', categoryName: 'ট্রান্সফার', description: `${name(b.fromAccountId)} → ${name(b.toAccountId)}`, note: b.note || '', date: b.date, time: b.time, paymentMethod: 'Transfer', reference: '', receiptUrl: '', status: 'active', history: [], createdAt: new Date(), updatedAt: new Date() }
  await col('transactions').insertOne(doc)
  res.status(201).json({ item: doc })
}))
r.patch('/:id', validate({ body: base.partial().strict() }), wrap(async (req, res) => {
  const item = await col('accounts').findOneAndUpdate({ _id: req.params.id, userId: req.user.uid }, { $set: { ...req.body, updatedAt: new Date() } }, { returnDocument: 'after' })
  if (!item) throw notFound()
  res.json({ item })
}))
for (const [path, flag] of [['archive', true], ['restore', false]]) {
  r.post(`/:id/${path}`, wrap(async (req, res) => {
    const acc = await col('accounts').findOne({ _id: req.params.id, userId: req.user.uid })
    if (!acc) throw notFound()
    if (flag && acc.isDefault) throw unprocessable('ডিফল্ট অ্যাকাউন্ট আর্কাইভ করা যাবে না।')
    await col('accounts').updateOne({ _id: acc._id }, { $set: { isArchived: flag, updatedAt: new Date() } })
    res.json({ ok: true })
  }))
}
export default r
