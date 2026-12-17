import { Router } from 'express'
import { z } from 'zod'
import { col } from '../config/db.js'
import { wrap } from '../lib/errors.js'
import { validate } from '../middleware/validate.js'
import { accountBalances, budgetRange, budgetSpent, buildTxMatch } from '../lib/personal.js'
import { dateStr } from '../lib/schemas.js'
import { round2, today } from '../lib/util.js'

const r = Router()
const pad = (n) => String(n).padStart(2, '0')
const ds = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const pd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const addDays = (s, n) => { const d = pd(s); d.setDate(d.getDate() + n); return ds(d) }
const diffDays = (a, b) => Math.round((pd(b) - pd(a)) / 86400000)
const monthStart = (s) => `${s.slice(0, 7)}-01`
const monthEnd = (s) => { const d = pd(s); return ds(new Date(d.getFullYear(), d.getMonth() + 1, 0)) }
const addMonths = (s, n) => { const d = pd(monthStart(s)); d.setMonth(d.getMonth() + n); return ds(d) }

const q = z.object({
  from: dateStr.optional(), to: dateStr.optional(), grain: z.enum(['day', 'week', 'month', 'year']).optional(), weekStart: z.coerce.number().int().min(0).max(6).optional(),
  type: z.enum(['income', 'expense']).optional(), accountId: z.string().max(100).optional(), categoryId: z.string().max(100).optional(), category: z.string().max(60).optional(), paymentMethod: z.string().max(30).optional(),
  min: z.coerce.number().min(0).optional(), max: z.coerce.number().min(0).optional(),
})
function bucketKey(date, grain, weekStart) {
  if (grain === 'day') return date
  if (grain === 'month') return date.slice(0, 7)
  if (grain === 'year') return date.slice(0, 4)
  const dow = (pd(date).getDay() - weekStart + 7) % 7
  return addDays(date, -dow)
}
const sumBy = (rows, t) => round2(rows.filter((x) => x._id.t === t).reduce((s, x) => s + x.sum, 0))

async function dailyRows(userId, f) {
  const m = buildTxMatch(userId, f)
  if (!f.type) m.$and.push({ type: { $in: ['income', 'expense'] } }) // transfers are never income/expense
  return col('transactions').aggregate([{ $match: m }, { $group: { _id: { d: '$date', t: '$type' }, sum: { $sum: '$amount' }, n: { $sum: 1 } } }]).toArray()
}
function seriesFrom(rows, grain, weekStart) {
  const map = {}
  for (const x of rows) { const k = bucketKey(x._id.d, grain, weekStart); const s = (map[k] ||= { key: k, income: 0, expense: 0 }); s[x._id.t] = round2(s[x._id.t] + x.sum) }
  return Object.values(map).sort((a, b) => a.key.localeCompare(b.key)).map((s) => ({ ...s, net: round2(s.income - s.expense) }))
}

// One aggregated payload for the dashboard (personal system only; groups and হিসাব কিতাব have their own endpoints).
r.get('/dashboard', validate({ query: q }), wrap(async (req, res) => {
  const userId = req.user.uid
  const t0 = today()
  const from = req.query.from || monthStart(t0)
  const to = req.query.to || monthEnd(t0)
  const span = Math.max(1, diffDays(from, to) + 1)
  const ws = req.query.weekStart ?? 6
  const grain = req.query.grain || (span <= 31 ? 'day' : span <= 120 ? 'week' : span <= 800 ? 'month' : 'year')
  const base = { accountId: req.query.accountId, categoryId: req.query.categoryId, category: req.query.category, paymentMethod: req.query.paymentMethod, min: req.query.min, max: req.query.max, type: req.query.type }
  const f = { ...base, from, to }
  const prevTo = addDays(from, -1), prevFrom = addDays(from, -span)

  const [rows, prevRows, catRows, incRows, accountsRaw, goals, debts, payments, budgets, recent] = await Promise.all([
    dailyRows(userId, f), dailyRows(userId, { ...base, from: prevFrom, to: prevTo }),
    col('transactions').aggregate([{ $match: buildTxMatch(userId, { ...f, type: 'expense' }) }, { $group: { _id: { id: '$categoryId', name: '$categoryName' }, sum: { $sum: '$amount' }, n: { $sum: 1 } } }, { $sort: { sum: -1 } }]).toArray(),
    col('transactions').aggregate([{ $match: buildTxMatch(userId, { ...f, type: 'income' }) }, { $group: { _id: { id: '$categoryId', name: '$categoryName' }, sum: { $sum: '$amount' }, n: { $sum: 1 } } }, { $sort: { sum: -1 } }]).toArray(),
    col('accounts').find({ userId }).toArray(),
    col('goals').find({ userId, status: { $ne: 'archived' } }).toArray(),
    col('debts').find({ userId }).toArray(),
    col('debtPayments').aggregate([{ $match: { userId } }, { $group: { _id: '$debtId', sum: { $sum: '$amount' } } }]).toArray(),
    col('budgets').find({ userId }).toArray(),
    col('transactions').find(buildTxMatch(userId, f)).sort({ date: -1, time: -1, createdAt: -1 }).limit(8).toArray(),
  ])
  const totals = { income: sumBy(rows, 'income'), expense: sumBy(rows, 'expense') }
  totals.net = round2(totals.income - totals.expense)
  const prevTotals = { income: sumBy(prevRows, 'income'), expense: sumBy(prevRows, 'expense') }
  const accounts = await accountBalances(userId, accountsRaw)
  const goalSaved = (g) => round2((g.entries || []).reduce((a, e) => a + e.amount, 0))
  const savingsTotal = round2(goals.reduce((s, g) => s + goalSaved(g), 0))
  const totalBalance = round2(accounts.filter((a) => !a.isArchived).reduce((s, a) => s + a.currentBalance, 0))

  // comparison: this month vs last month under the same non-date filters
  const thisFrom = monthStart(t0), lastFrom = addMonths(t0, -1)
  const [cm, lm] = await Promise.all([dailyRows(userId, { ...base, from: thisFrom, to: monthEnd(t0) }), dailyRows(userId, { ...base, from: lastFrom, to: monthEnd(lastFrom) })])
  const sav = (a, b) => round2(goals.reduce((s, g) => s + (g.entries || []).filter((e) => e.date >= a && e.date <= b).reduce((x, e) => x + e.amount, 0), 0))
  const comparison = { current: { income: sumBy(cm, 'income'), expense: sumBy(cm, 'expense'), savings: sav(thisFrom, monthEnd(t0)) }, previous: { income: sumBy(lm, 'income'), expense: sumBy(lm, 'expense'), savings: sav(lastFrom, monthEnd(lastFrom)) } }

  const cashflow = seriesFrom(await dailyRows(userId, { ...base, from: addMonths(t0, -5), to: monthEnd(t0) }), 'month', ws)
  const heatFrom = diffDays(from, to) > 400 ? addDays(to, -400) : from
  const heat = {}
  for (const x of rows) { if (x._id.d < heatFrom) continue; const h = (heat[x._id.d] ||= { date: x._id.d, count: 0, amount: 0 }); h.count += x.n; h.amount = round2(h.amount + x.sum) }

  const activeBudgets = await Promise.all(budgets.filter((b) => { const rg = budgetRange(b); return t0 >= rg.from && t0 <= rg.to }).map(async (b) => { const spent = await budgetSpent(userId, b); return { _id: b._id, label: b.label, scope: b.scope, limit: b.limit, spent, remaining: round2(b.limit - spent), pct: b.limit ? Math.round((spent / b.limit) * 100) : 0 } }))
  const paid = Object.fromEntries(payments.map((p) => [p._id, p.sum]))
  const debtTotal = (type) => round2(debts.filter((d) => d.type === type).reduce((s, d) => s + Math.max(0, d.totalAmount - (paid[d._id] || 0)), 0))

  res.json({
    range: { from, to, span, grain },
    balance: { total: totalBalance, available: round2(totalBalance - savingsTotal), savings: savingsTotal, accounts: accounts.filter((a) => !a.isArchived).map((a) => ({ _id: a._id, name: a.name, type: a.type, balance: a.currentBalance })) },
    totals, prev: { totals: prevTotals, series: seriesFrom(prevRows, grain, ws) }, series: seriesFrom(rows, grain, ws),
    expenseCategories: catRows.map((c) => ({ id: c._id.id, name: c._id.name, value: round2(c.sum), count: c.n })),
    incomeCategories: incRows.map((c) => ({ id: c._id.id, name: c._id.name, value: round2(c.sum), count: c.n })),
    cashflow, comparison, heatmap: Object.values(heat), budgets: activeBudgets,
    goals: goals.map((g) => { const s = goalSaved(g); return { _id: g._id, name: g.name, target: g.targetAmount, saved: s, pct: g.targetAmount ? Math.min(100, Math.round((s / g.targetAmount) * 100)) : 0 } }).slice(0, 4),
    debts: { receivable: debtTotal('receivable'), payable: debtTotal('payable') },
    recent,
  })
}))
export default r
