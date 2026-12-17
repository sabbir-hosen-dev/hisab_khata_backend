import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, notFound, conflict } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { newId } from '../lib/util.js'
import { text } from '../lib/schemas.js'

// Custom values behind every "অন্যান্য / Other" option. Isolated per user + section + field.
const r = Router()
const SECTIONS = ['personal', 'kitab', 'group', 'account', 'payment', 'general']
const fieldKey = z.string().regex(/^[a-z][a-zA-Z0-9_]{1,40}$/)
const nameSchema = text(40).transform((s) => s.replace(/\s+/g, ' ')).refine((s) => s.length >= 1, 'নাম লিখুন')
const keyOf = (name) => name.normalize('NFC').toLowerCase()

r.get('/', validate({ query: z.object({ section: z.enum(SECTIONS).optional(), fieldKey: fieldKey.optional() }) }), wrap(async (req, res) => {
  const m = { userId: req.user.uid, ...(req.query.section ? { section: req.query.section } : {}), ...(req.query.fieldKey ? { fieldKey: req.query.fieldKey } : {}) }
  res.json({ items: await col('categories').find(m).sort({ createdAt: 1 }).toArray() })
}))
r.post('/', validate({ body: z.object({ section: z.enum(SECTIONS), fieldKey, name: nameSchema, icon: z.string().max(30).optional() }) }), wrap(async (req, res) => {
  const b = req.body
  const existing = await col('categories').findOne({ userId: req.user.uid, section: b.section, fieldKey: b.fieldKey, nameKey: keyOf(b.name) })
  if (existing) throw conflict('এই নামটি আগে থেকেই আছে।', 'DUPLICATE_NAME')
  const doc = { _id: newId('CV'), userId: req.user.uid, section: b.section, fieldKey: b.fieldKey, name: b.name, nameKey: keyOf(b.name), icon: b.icon || '', createdAt: new Date(), updatedAt: new Date() }
  await col('categories').insertOne(doc)
  res.status(201).json({ item: doc })
}))
r.patch('/:id', validate({ body: z.object({ name: nameSchema.optional(), icon: z.string().max(30).optional() }).strict() }), wrap(async (req, res) => {
  const cur = await col('categories').findOne({ _id: req.params.id, userId: req.user.uid })
  if (!cur) throw notFound()
  const set = { updatedAt: new Date() }
  if (req.body.icon !== undefined) set.icon = req.body.icon
  if (req.body.name) {
    const k = keyOf(req.body.name)
    if (k !== cur.nameKey && (await col('categories').findOne({ userId: cur.userId, section: cur.section, fieldKey: cur.fieldKey, nameKey: k }))) throw conflict('এই নামটি আগে থেকেই আছে।', 'DUPLICATE_NAME')
    set.name = req.body.name; set.nameKey = k // saved records keep their own name snapshot, so history is never rewritten
  }
  res.json({ item: await col('categories').findOneAndUpdate({ _id: cur._id }, { $set: set }, { returnDocument: 'after' }) })
}))
// Only unused custom values can be deleted; history is never touched.
r.delete('/:id', wrap(async (req, res) => {
  const cur = await col('categories').findOne({ _id: req.params.id, userId: req.user.uid })
  if (!cur) throw notFound()
  const u = req.user.uid
  const checks = { personal: () => col('transactions').countDocuments({ userId: u, categoryId: cur._id }), kitab: () => col('kitabLedgers').countDocuments({ userId: u, categoryId: cur._id }), group: () => col('groupTransactions').countDocuments({ categoryId: cur._id, createdBy: u }) }
  const used = checks[cur.section] ? await checks[cur.section]() : 0
  if (used > 0) throw conflict('এটি রেকর্ডে ব্যবহৃত হচ্ছে, তাই মুছা যাবে না।', 'IN_USE')
  await col('categories').deleteOne({ _id: cur._id })
  res.json({ ok: true })
}))
export default r
