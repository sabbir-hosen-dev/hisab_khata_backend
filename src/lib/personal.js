import { col } from '../config/db.js'
import { escapeRegex, round2, num } from './util.js'
import { notify } from './activity.js'

// Money moves only through account balances: opening + income - expense - transfers out + transfers in.
// Transfers are NOT income/expense. Savings/group/kitab records are never part of this.
export async function accountBalances(userId, accounts) {
  const rows = await col('transactions').aggregate([
    { $match: { userId, status: 'active' } },
    { $group: { _id: { a: '$accountId', t: '$type' }, sum: { $sum: '$amount' } } },
  ]).toArray()
  const inRows = await col('transactions').aggregate([
    { $match: { userId, status: 'active', type: 'transfer' } },
    { $group: { _id: '$toAccountId', sum: { $sum: '$amount' } } },
  ]).toArray()
  const by = {}
  const slot = (id) => (by[id] ||= { income: 0, expense: 0, transferOut: 0, transferIn: 0 })
  rows.forEach((r) => { const s = slot(r._id.a); if (r._id.t === 'income') s.income = r.sum; else if (r._id.t === 'expense') s.expense = r.sum; else s.transferOut = r.sum })
  inRows.forEach((r) => { slot(r._id).transferIn = r.sum })
  return accounts.map((a) => {
    const s = by[a._id] || { income: 0, expense: 0, transferOut: 0, transferIn: 0 }
    return { ...a, totalIncome: round2(s.income), totalExpense: round2(s.expense), transferIn: round2(s.transferIn), transferOut: round2(s.transferOut), currentBalance: round2(num(a.openingBalance) + s.income - s.expense - s.transferOut + s.transferIn) }
  })
}
export async function ensureDefaultAccount(userId) {
  try { await upsertDefaultAccount(userId) } catch (e) { if (e?.code === 11000) await upsertDefaultAccount(userId); else throw e } // concurrent first sign-in
}
async function upsertDefaultAccount(userId) {
  await col('accounts').updateOne({ _id: `ACC-${userId}-cash` }, { $setOnInsert: { userId, name: 'নগদ (Cash)', type: 'cash', typeLabel: '', openingBalance: 0, isArchived: false, isDefault: true, createdAt: new Date(), updatedAt: new Date() } }, { upsert: true })
}

// Shared filter -> Mongo match for list, export and dashboard.
export function buildTxMatch(userId, f = {}) {
  const and = [{ userId }, { status: f.status || 'active' }]
  if (f.from || f.to) and.push({ date: { ...(f.from ? { $gte: f.from } : {}), ...(f.to ? { $lte: f.to } : {}) } })
  if (f.type) and.push({ type: f.type })
  if (f.accountId) and.push({ $or: [{ accountId: f.accountId }, { toAccountId: f.accountId }] })
  if (f.categoryId) and.push({ categoryId: f.categoryId })
  if (f.category) and.push({ categoryName: f.category })
  if (f.paymentMethod) and.push({ paymentMethod: f.paymentMethod })
  if (f.min !== undefined || f.max !== undefined) and.push({ amount: { ...(f.min !== undefined ? { $gte: f.min } : {}), ...(f.max !== undefined ? { $lte: f.max } : {}) } })
  if (f.q) {
    const rx = new RegExp(escapeRegex(f.q), 'i')
    const or = [{ description: rx }, { categoryName: rx }, { note: rx }, { reference: rx }, { _id: rx }]
    if (Number.isFinite(Number(f.q))) or.push({ amount: Number(f.q) })
    and.push({ $or: or })
  }
  return { $and: and }
}
export const TX_SORT = { new: { date: -1, time: -1, createdAt: -1 }, old: { date: 1, time: 1, createdAt: 1 }, high: { amount: -1 }, low: { amount: 1 } }

// Budget period: month ("YYYY-MM"), week (from/to) or custom (from/to).
export function budgetRange(b) {
  if (b.periodType === 'month') { const [y, m] = b.month.split('-').map(Number); const last = new Date(y, m, 0).getDate(); return { from: `${b.month}-01`, to: `${b.month}-${String(last).padStart(2, '0')}` } }
  return { from: b.from, to: b.to }
}
export async function budgetSpent(userId, b) {
  const { from, to } = budgetRange(b)
  const match = { userId, status: 'active', type: 'expense', date: { $gte: from, $lte: to } }
  if (b.scope !== 'all') match.categoryId = b.scope
  const r = await col('transactions').aggregate([{ $match: match }, { $group: { _id: null, sum: { $sum: '$amount' } } }]).toArray()
  return round2(r[0]?.sum || 0)
}
// After an expense is saved: one notification per budget/level/period.
export async function checkBudgetAlerts(userId, date) {
  const budgets = await col('budgets').find({ userId }).toArray()
  for (const b of budgets) {
    const { from, to } = budgetRange(b)
    if (date < from || date > to) continue
    const spent = await budgetSpent(userId, b)
    const level = spent > b.limit ? 'exceeded' : spent >= b.limit * 0.8 ? 'warning' : null
    if (!level) continue
    await notify(userId, { type: 'budget_warning', key: `BW-${userId}-${b._id}-${from}-${level}`, title: level === 'exceeded' ? 'বাজেট সীমা অতিক্রম!' : 'বাজেট সতর্কতা (৮০%)', message: `${b.label || 'বাজেট'}: ${level === 'exceeded' ? 'সীমা ছাড়িয়ে গেছে।' : '৮০% ব্যবহৃত হয়েছে।'}`, link: '/personal?tab=plan' })
  }
}
