import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap, unprocessable } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { logActivity } from '../lib/activity.js'
import { dateStr } from '../lib/schemas.js'
import { mergeSettings } from '../lib/settings.js'

const r = Router()
const PERSONAL = ['accounts', 'transactions', 'categories', 'debts', 'debtPayments', 'budgets', 'goals', 'recurring']
const KITAB = ['kitabLedgers', 'kitabTransactions']
const DATE_FIELD = { transactions: 'date', kitabTransactions: 'transactionDate' }
const range = (c, f, t) => (DATE_FIELD[c] && (f || t) ? { [DATE_FIELD[c]]: { ...(f ? { $gte: f } : {}), ...(t ? { $lte: t } : {}) } } : {})
const strip = ({ userId, ...rest }) => rest

async function collect(uid, names, from, to) {
  const out = {}
  for (const c of names) out[c] = (await col(c).find({ userId: uid, ...range(c, from, to) }).toArray()).map(strip)
  return out
}
async function groupsData(uid, from, to) {
  const mem = await col('groupMembers').find({ userId: uid, status: 'active' }).toArray()
  const out = []
  for (const m of mem) {
    const g = await col('groups').findOne({ _id: m.groupId }, { projection: { inviteCode: 0 } })
    if (!g) continue
    const [members, txs] = await Promise.all([col('groupMembers').find({ groupId: g._id }).project({ userId: 1, name: 1, role: 1, status: 1, joinedAt: 1 }).toArray(), col('groupTransactions').find({ groupId: g._id, ...(from || to ? { transactionDate: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } } : {}) }).toArray()])
    out.push({ group: g, members, transactions: txs, myRole: m.role })
  }
  return out
}

r.get('/export', validate({ query: z.object({ scope: z.enum(['personal', 'groups', 'kitab', 'all']).default('all'), from: dateStr.optional(), to: dateStr.optional() }) }), wrap(async (req, res) => {
  const { scope, from, to } = req.query
  const uid = req.user.uid
  const data = {}
  if (scope === 'personal' || scope === 'all') data.personal = await collect(uid, PERSONAL, from, to)
  if (scope === 'kitab' || scope === 'all') data.kitab = await collect(uid, KITAB, from, to)
  if (scope === 'groups' || scope === 'all') data.groups = await groupsData(uid, from, to)
  await logActivity(uid, 'export', `ডেটা এক্সপোর্ট (${scope})`, { scope, from, to })
  res.json({ meta: { app: 'hisab-khata', kind: 'export', version: 2, scope, from: from || null, to: to || null, createdAt: new Date().toISOString() }, data })
}))

// Full personal backup (personal + hisab kitab + settings). Group data is shared, so it is exported, not backed up.
r.get('/backup', wrap(async (req, res) => {
  const uid = req.user.uid
  const [personal, kitab, settings, user] = await Promise.all([collect(uid, PERSONAL), collect(uid, KITAB), col('settings').findOne({ _id: uid }), col('users').findOne({ _id: uid })])
  const { _recent, _id, updatedAt, backup, ...prefs } = settings || {}
  const payload = { meta: { app: 'hisab-khata', kind: 'backup', version: 2, createdAt: new Date().toISOString() }, data: { profile: { fullName: user?.fullName, phone: user?.phone }, settings: mergeSettings(prefs), personal, kitab } }
  const bytes = Buffer.byteLength(JSON.stringify(payload))
  await col('settings').updateOne({ _id: uid }, { $set: { 'backup.lastBackupAt': new Date(), 'backup.lastBackupBytes': bytes } }, { upsert: true })
  await logActivity(uid, 'backup', 'ব্যাকআপ তৈরি হয়েছে', { bytes })
  res.json(payload)
}))

const DATE_KEYS = new Set(['createdAt', 'updatedAt', 'deletedAt'])
function sanitize(v) {
  if (Array.isArray(v)) return v.map(sanitize)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('$') && !k.includes('.')).map(([k, x]) => [k, DATE_KEYS.has(k) && typeof x === 'string' ? new Date(x) : sanitize(x)]))
  return v
}
const okNum = (n) => typeof n === 'number' && Number.isFinite(n)
const RULES = {
  accounts: (d) => typeof d.name === 'string' && okNum(d.openingBalance ?? 0),
  transactions: (d) => ['income', 'expense', 'transfer'].includes(d.type) && okNum(d.amount) && d.amount > 0 && /^\d{4}-\d{2}-\d{2}$/.test(d.date),
  categories: (d) => typeof d.name === 'string' && typeof d.section === 'string' && typeof d.fieldKey === 'string',
  debts: (d) => ['receivable', 'payable'].includes(d.type) && okNum(d.totalAmount),
  debtPayments: (d) => typeof d.debtId === 'string' && okNum(d.amount),
  budgets: (d) => okNum(d.limit), goals: (d) => okNum(d.targetAmount), recurring: (d) => okNum(d.amount),
  kitabLedgers: (d) => typeof d.name === 'string', kitabTransactions: (d) => typeof d.ledgerId === 'string' && ['given', 'received'].includes(d.type) && okNum(d.amount),
}
const restoreBody = z.object({ meta: z.object({ app: z.literal('hisab-khata'), kind: z.literal('backup'), version: z.number().int().min(1).max(2) }), data: z.object({ personal: z.record(z.array(z.record(z.any()))).optional(), kitab: z.record(z.array(z.record(z.any()))).optional() }).passthrough() })
// Restore = merge. Existing records are NEVER overwritten (insert-if-missing); every record is forced to the caller's userId.
r.post('/restore', validate({ body: restoreBody, query: z.object({ dryRun: z.enum(['true', 'false']).optional() }) }), wrap(async (req, res) => {
  const uid = req.user.uid
  const sets = { ...(req.body.data.personal || {}), ...(req.body.data.kitab || {}) }
  const total = Object.values(sets).reduce((s, a) => s + a.length, 0)
  if (total === 0) throw unprocessable('ব্যাকআপ ফাইলে কোনো ডেটা নেই।', 'EMPTY_BACKUP')
  if (total > 50000) throw unprocessable('ব্যাকআপ ফাইল অনেক বড়।', 'TOO_LARGE')
  const report = {}
  for (const [name, docs] of Object.entries(sets)) {
    if (!RULES[name]) { report[name] = { ignored: docs.length }; continue }
    const valid = docs.filter((d) => typeof d._id === 'string' && d._id.length <= 100 && RULES[name](d))
    report[name] = { received: docs.length, invalid: docs.length - valid.length, inserted: 0, skipped: 0 }
    if (req.query.dryRun === 'true' || !valid.length) continue
    const ops = valid.map((d) => { const { _id, ...rest } = sanitize(d); return { updateOne: { filter: { _id }, update: { $setOnInsert: { ...rest, userId: uid } }, upsert: true } } })
    try { const rs = await col(name).bulkWrite(ops, { ordered: false }); report[name].inserted = rs.upsertedCount; report[name].skipped = valid.length - rs.upsertedCount } catch (e) {
      const inserted = e?.result?.upsertedCount ?? e?.result?.nUpserted ?? 0
      report[name].inserted = inserted; report[name].skipped = valid.length - inserted
    }
  }
  if (req.query.dryRun !== 'true') await logActivity(uid, 'backup', 'ব্যাকআপ রিস্টোর (merge)', { report })
  res.json({ dryRun: req.query.dryRun === 'true', report })
}))
export default r
