import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, notFound, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { amount, clientId, dateStr, text } from '../lib/schemas.js'
import { newId, round2, today } from '../lib/util.js'

const r = Router()
const view = (d, paid) => { const remaining = round2(d.totalAmount - paid); return { ...d, paid: round2(paid), remaining, status: remaining <= 0 ? 'settled' : paid > 0 ? 'partial' : 'unpaid' } }
const body = z.object({ type: z.enum(['receivable', 'payable']), personName: text(80).min(1, 'ব্যক্তির নাম দিন'), phone: text(20).optional(), totalAmount: amount, issueDate: dateStr, dueDate: dateStr.or(z.literal('')).optional(), note: text(300).optional() })

r.get('/', wrap(async (req, res) => {
  const userId = req.user.uid
  const [debts, sums] = await Promise.all([
    col('debts').find({ userId }).sort({ issueDate: -1, createdAt: -1 }).toArray(),
    col('debtPayments').aggregate([{ $match: { userId } }, { $group: { _id: '$debtId', sum: { $sum: '$amount' } } }]).toArray(),
  ])
  const by = Object.fromEntries(sums.map((s) => [s._id, s.sum]))
  const items = debts.map((d) => view(d, by[d._id] || 0))
  const t = (type) => round2(items.filter((d) => d.type === type).reduce((s, d) => s + Math.max(0, d.remaining), 0))
  res.json({ items, totals: { receivable: t('receivable'), payable: t('payable') } })
}))
r.post('/', validate({ body: body.extend({ clientId: clientId.optional() }) }), wrap(async (req, res) => {
  const { clientId: cid, ...b } = req.body
  const doc = { _id: cid || newId('DBT'), userId: req.user.uid, ...b, phone: b.phone || '', dueDate: b.dueDate || '', note: b.note || '', createdAt: new Date(), updatedAt: new Date() }
  await col('debts').insertOne(doc)
  res.status(201).json({ item: view(doc, 0) })
}))
r.patch('/:id', validate({ body: z.object({ personName: text(80).min(1).optional(), phone: text(20).optional(), dueDate: dateStr.or(z.literal('')).optional(), note: text(300).optional() }).strict() }), wrap(async (req, res) => {
  const item = await col('debts').findOneAndUpdate({ _id: req.params.id, userId: req.user.uid }, { $set: { ...req.body, updatedAt: new Date() } }, { returnDocument: 'after' })
  if (!item) throw notFound()
  res.json({ item })
}))
r.get('/:id/payments', wrap(async (req, res) => res.json({ items: await col('debtPayments').find({ userId: req.user.uid, debtId: req.params.id }).sort({ date: -1, createdAt: -1 }).toArray() })))
r.post('/:id/payments', validate({ body: z.object({ clientId: clientId.optional(), amount, date: dateStr.default(today()), method: text(30).default('Cash'), note: text(200).optional() }) }), wrap(async (req, res) => {
  const userId = req.user.uid
  const debt = await col('debts').findOne({ _id: req.params.id, userId })
  if (!debt) throw notFound()
  const paid = (await col('debtPayments').aggregate([{ $match: { userId, debtId: debt._id } }, { $group: { _id: null, s: { $sum: '$amount' } } }]).toArray())[0]?.s || 0
  const remaining = round2(debt.totalAmount - paid)
  if (req.body.amount > remaining + 0.001) throw unprocessable(`বাকি টাকার (${remaining}) বেশি পরিশোধ করা যাবে না।`, 'OVERPAYMENT')
  const doc = { _id: req.body.clientId || newId('DPM'), userId, debtId: debt._id, amount: req.body.amount, date: req.body.date, method: req.body.method, note: req.body.note || '', createdAt: new Date() }
  await col('debtPayments').insertOne(doc)
  res.status(201).json({ item: doc })
}))
export default r
