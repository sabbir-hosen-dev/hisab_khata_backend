import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, notFound, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { amount, clientId, dateStr, idStr, text } from '../lib/schemas.js'
import { budgetRange, budgetSpent, ensureDefaultAccount } from '../lib/personal.js'
import { notify } from '../lib/activity.js'
import { newId, round2, today } from '../lib/util.js'
import { nextDue, pd } from '../lib/recur.js'

// ---------------- Budgets ----------------
export const budgets = Router()
const budgetBody = z.object({ scope: idStr, label: text(80).min(1), periodType: z.enum(['month', 'week', 'custom']), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), from: dateStr.optional(), to: dateStr.optional(), limit: amount }).superRefine((b, c) => {
  if (b.periodType === 'month' && !b.month) c.addIssue({ code: 'custom', message: 'মাস নির্বাচন করুন', path: ['month'] })
  if (b.periodType !== 'month' && (!b.from || !b.to || b.from > b.to)) c.addIssue({ code: 'custom', message: 'সঠিক তারিখ সীমা দিন', path: ['from'] })
})
budgets.get('/', wrap(async (req, res) => {
  const list = await col('budgets').find({ userId: req.user.uid }).sort({ createdAt: -1 }).toArray()
  const items = await Promise.all(list.map(async (b) => { const spent = await budgetSpent(req.user.uid, b); return { ...b, ...budgetRange(b), spent, remaining: round2(b.limit - spent), pct: b.limit ? Math.round((spent / b.limit) * 100) : 0 } }))
  res.json({ items })
}))
budgets.put('/', validate({ body: budgetBody }), wrap(async (req, res) => {
  const b = req.body
  const key = b.periodType === 'month' ? b.month : `${b.from}_${b.to}`
  const _id = `${req.user.uid}_${b.scope}_${b.periodType}_${key}`
  const item = await col('budgets').findOneAndUpdate({ _id }, { $set: { userId: req.user.uid, ...b, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true, returnDocument: 'after' })
  res.json({ item })
}))
budgets.delete('/:id', wrap(async (req, res) => { await col('budgets').deleteOne({ _id: req.params.id, userId: req.user.uid }); res.json({ ok: true }) }))

// ---------------- Savings goals (internal allocation: never income/expense) ----------------
export const goals = Router()
const saved = (g) => round2((g.entries || []).reduce((s, e) => s + e.amount, 0))
const gview = (g) => { const s = saved(g); return { ...g, saved: s, remaining: round2(Math.max(0, g.targetAmount - s)), pct: g.targetAmount ? Math.min(100, Math.round((s / g.targetAmount) * 100)) : 0 } }
goals.get('/', wrap(async (req, res) => {
  const items = (await col('goals').find({ userId: req.user.uid }).sort({ createdAt: -1 }).toArray()).map(gview)
  res.json({ items, totalSaved: round2(items.filter((g) => g.status !== 'archived').reduce((s, g) => s + g.saved, 0)) })
}))
goals.post('/', validate({ body: z.object({ clientId: clientId.optional(), name: text(80).min(1, 'লক্ষ্যের নাম দিন'), targetAmount: amount, targetDate: dateStr.or(z.literal('')).optional() }) }), wrap(async (req, res) => {
  const doc = { _id: req.body.clientId || newId('SAV'), userId: req.user.uid, name: req.body.name, targetAmount: req.body.targetAmount, targetDate: req.body.targetDate || '', status: 'active', entries: [], createdAt: new Date(), updatedAt: new Date() }
  await col('goals').insertOne(doc)
  res.status(201).json({ item: gview(doc) })
}))
goals.post('/:id/entries', validate({ body: z.object({ kind: z.enum(['deposit', 'withdraw']), amount, date: dateStr.default(today()), note: text(100).optional() }) }), wrap(async (req, res) => {
  const userId = req.user.uid
  const g = await col('goals').findOne({ _id: req.params.id, userId })
  if (!g) throw notFound()
  const cur = saved(g)
  const delta = req.body.kind === 'deposit' ? req.body.amount : -req.body.amount
  if (cur + delta < -0.001) throw unprocessable('সঞ্চয়ের চেয়ে বেশি তোলা যাবে না।', 'INSUFFICIENT_SAVINGS')
  const status = round2(cur + delta) >= g.targetAmount ? 'completed' : 'active'
  const item = await col('goals').findOneAndUpdate({ _id: g._id, userId }, { $push: { entries: { id: newId('SE'), amount: delta, date: req.body.date, note: req.body.note || '' } }, $set: { status, updatedAt: new Date() } }, { returnDocument: 'after' })
  if (status === 'completed' && g.status !== 'completed') await notify(userId, { type: 'savings_goal', key: `SG-${g._id}`, title: 'সঞ্চয় লক্ষ্য পূরণ!', message: `"${g.name}" লক্ষ্য সম্পূর্ণ হয়েছে।`, link: '/personal?tab=plan' })
  res.json({ item: gview(item) })
}))
goals.post('/:id/archive', wrap(async (req, res) => { await col('goals').updateOne({ _id: req.params.id, userId: req.user.uid }, { $set: { status: 'archived' } }); res.json({ ok: true }) }))

// ---------------- Recurring (due detection on app open; user confirms; duplicate-safe) ----------------
export const recurring = Router()
const recBody = z.object({ type: z.enum(['income', 'expense']), amount, accountId: idStr, categoryId: idStr, categoryName: text(60).min(1), description: text(120).min(1, 'বিবরণ দিন'), frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly', 'custom']), intervalDays: z.coerce.number().int().min(1).max(365).optional(), nextDueDate: dateStr })
recurring.get('/', wrap(async (req, res) => {
  const items = await col('recurring').find({ userId: req.user.uid }).sort({ nextDueDate: 1 }).toArray()
  const t = today()
  res.json({ items: items.map((x) => ({ ...x, due: x.active && x.nextDueDate <= t })) })
}))
recurring.post('/', validate({ body: recBody }), wrap(async (req, res) => {
  const b = req.body
  const doc = { _id: newId('REC'), userId: req.user.uid, ...b, intervalDays: b.intervalDays || 1, anchorDay: pd(b.nextDueDate).getDate(), active: true, createdAt: new Date(), updatedAt: new Date() }
  await col('recurring').insertOne(doc)
  res.status(201).json({ item: doc })
}))
recurring.patch('/:id', validate({ body: recBody.partial().extend({ active: z.boolean().optional() }).strict() }), wrap(async (req, res) => {
  const set = { ...req.body, updatedAt: new Date() }
  if (req.body.nextDueDate) set.anchorDay = pd(req.body.nextDueDate).getDate()
  const item = await col('recurring').findOneAndUpdate({ _id: req.params.id, userId: req.user.uid }, { $set: set }, { returnDocument: 'after' })
  if (!item) throw notFound()
  res.json({ item })
}))
recurring.delete('/:id', wrap(async (req, res) => { await col('recurring').deleteOne({ _id: req.params.id, userId: req.user.uid }); res.json({ ok: true }) }))
recurring.post('/:id/confirm', wrap(async (req, res) => {
  const userId = req.user.uid
  const x = await col('recurring').findOne({ _id: req.params.id, userId })
  if (!x) throw notFound()
  const acc = await col('accounts').findOne({ _id: x.accountId, userId, isArchived: { $ne: true } })
  const accountId = acc ? acc._id : `ACC-${userId}-cash`
  if (!acc) await ensureDefaultAccount(userId)
  const _id = `REC-${x._id}-${x.nextDueDate}` // one transaction per due date, ever
  const now = new Date()
  try { await col('transactions').insertOne({ _id, userId, type: x.type, amount: x.amount, accountId, toAccountId: null, categoryId: x.categoryId, categoryName: x.categoryName, description: `${x.description} (নিয়মিত)`, note: '', date: x.nextDueDate, time: '00:00', paymentMethod: 'Cash', reference: '', receiptUrl: '', status: 'active', history: [], recurringId: x._id, createdAt: now, updatedAt: now }) } catch (e) { if (e?.code !== 11000) throw e }
  const item = await col('recurring').findOneAndUpdate({ _id: x._id, userId, nextDueDate: x.nextDueDate }, { $set: { nextDueDate: nextDue(x.nextDueDate, x.frequency, x.anchorDay, x.intervalDays), lastPostedDate: x.nextDueDate, updatedAt: now } }, { returnDocument: 'after' })
  res.json({ item: item || x })
}))
recurring.post('/:id/skip', wrap(async (req, res) => {
  const x = await col('recurring').findOne({ _id: req.params.id, userId: req.user.uid })
  if (!x) throw notFound()
  const item = await col('recurring').findOneAndUpdate({ _id: x._id, nextDueDate: x.nextDueDate }, { $set: { nextDueDate: nextDue(x.nextDueDate, x.frequency, x.anchorDay, x.intervalDays), updatedAt: new Date() } }, { returnDocument: 'after' })
  res.json({ item: item || x })
}))
