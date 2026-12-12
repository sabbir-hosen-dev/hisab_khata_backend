<<<<<<< HEAD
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
=======
import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { todayIsoDate } from '../middleware/validate.js';
import { calculateGroupAccounting } from '../lib/groupLedger.js';

const router = Router();
router.use(requireAuth);

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

router.get('/dashboard', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const today = todayIsoDate();
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const from = String(req.query.from || defaultFrom);
    const to = String(req.query.to || today);

    const [accounts, txs, debts, kitabLedgers, kitabTxs, groups] = await Promise.all([
      db.collection('accounts').find({ userId: uid, isArchived: { $ne: true } }).toArray(),
      db
        .collection('transactions')
        .find({
          userId: uid,
          deletedAt: null,
          date: { $gte: from, $lte: to },
        })
        .toArray(),
      db.collection('debts').find({ userId: uid, status: 'open' }).toArray(),
      db.collection('hisabKitabLedgers').find({ userId: uid, isArchived: false }).toArray(),
      db.collection('hisabKitabTransactions').find({ userId: uid }).toArray(),
      db
        .collection('groups')
        .find({
          deletedAt: null,
          members: { $elemMatch: { uid, status: 'active' } },
        })
        .toArray(),
    ]);

    // 1. Personal System (Strictly isolated)
    const personalBalance = round2(
      accounts.reduce((sum, a) => sum + (Number(a.currentBalance) || 0), 0)
    );
    let periodIncome = 0;
    let periodExpense = 0;

    const dailyMap = new Map();
    const expenseCategoryMap = new Map();

    for (const t of txs) {
      const amt = Number(t.amount) || 0;
      if (!dailyMap.has(t.date)) {
        dailyMap.set(t.date, { date: t.date, income: 0, expense: 0, net: 0, count: 0 });
      }
      const dayEntry = dailyMap.get(t.date);
      dayEntry.count += 1;

      if (t.type === 'income') {
        periodIncome = round2(periodIncome + amt);
        dayEntry.income = round2(dayEntry.income + amt);
      } else if (t.type === 'expense') {
        periodExpense = round2(periodExpense + amt);
        dayEntry.expense = round2(dayEntry.expense + amt);
        expenseCategoryMap.set(t.category, round2((expenseCategoryMap.get(t.category) || 0) + amt));
      }
      dayEntry.net = round2(dayEntry.income - dayEntry.expense);
    }

    const trendSeries = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    const expenseBreakdown = Array.from(expenseCategoryMap.entries())
      .map(([category, amount]) => ({
        category,
        amount,
        percentage: periodExpense > 0 ? Math.round((amount / periodExpense) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

    const totalReceivable = round2(
      debts
        .filter((d) => d.direction === 'receivable')
        .reduce((s, d) => s + (d.remainingAmount || 0), 0)
    );
    const totalPayable = round2(
      debts
        .filter((d) => d.direction === 'payable')
        .reduce((s, d) => s + (d.remainingAmount || 0), 0)
    );

    // 2. Hisab Kitab System (Strictly isolated)
    let kitabGiven = 0;
    let kitabReceived = 0;
    for (const kt of kitabTxs) {
      if (kt.type === 'given') kitabGiven += Number(kt.amount) || 0;
      else if (kt.type === 'received') kitabReceived += Number(kt.amount) || 0;
    }

    // 3. Group Hisab System (Strictly isolated)
    const groupIds = groups.map((g) => g._id);
    const [gTxs, gSts] = groupIds.length
      ? await Promise.all([
          db.collection('groupTransactions').find({ groupId: { $in: groupIds }, deletedAt: null }).toArray(),
          db.collection('groupSettlements').find({ groupId: { $in: groupIds } }).toArray(),
        ])
      : [[], []];

    let totalGroupWallet = 0;
    let myGroupReceivable = 0;
    let myGroupPayable = 0;

    for (const g of groups) {
      const k = g._id.toString();
      const acc = calculateGroupAccounting({
        members: g.members,
        transactions: gTxs.filter((x) => x.groupId.toString() === k),
        settlements: gSts.filter((x) => x.groupId.toString() === k),
      });
      totalGroupWallet = round2(totalGroupWallet + acc.walletBalance);
      const me = acc.members.find((m) => m.uid === uid);
      if (me) {
        myGroupReceivable = round2(myGroupReceivable + me.toReceive);
        myGroupPayable = round2(myGroupPayable + me.toPay);
      }
    }

    res.json({
      ok: true,
      range: { from, to },
      personal: {
        totalBalance: personalBalance,
        periodIncome,
        periodExpense,
        netCashflow: round2(periodIncome - periodExpense),
        totalReceivable,
        totalPayable,
        accountCount: accounts.length,
        trendSeries,
        expenseBreakdown,
      },
      hisabKitab: {
        activeLedgers: kitabLedgers.length,
        totalGiven: round2(kitabGiven),
        totalReceived: round2(kitabReceived),
        netDifference: round2(kitabGiven - kitabReceived),
      },
      groupHisab: {
        activeGroups: groups.length,
        totalGroupWallet,
        myGroupReceivable,
        myGroupPayable,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/export', async (req, res, next) => {
  try {
    const db = getDb();
    const uid = req.user.uid;
    const scope = String(req.query.scope || 'personal'); // personal | kitab
    const format = String(req.query.format || 'csv'); // csv | json

    let rows = [];
    if (scope === 'kitab') {
      const txs = await db
        .collection('hisabKitabTransactions')
        .find({ userId: uid })
        .sort({ transactionDate: -1 })
        .toArray();
      rows = txs.map((t) => ({
        date: t.transactionDate,
        time: t.transactionTime,
        type: t.type,
        amount: t.amount,
        purpose: t.purpose,
        notes: t.notes,
      }));
    } else {
      const txs = await db
        .collection('transactions')
        .find({ userId: uid, deletedAt: null })
        .sort({ date: -1 })
        .toArray();
      rows = txs.map((t) => ({
        date: t.date,
        time: t.time,
        type: t.type,
        category: t.category,
        amount: t.amount,
        description: t.description,
        paymentMethod: t.paymentMethod,
        note: t.note,
      }));
    }

    if (format === 'json') {
      return res.json({ ok: true, scope, count: rows.length, rows });
    }

    const headers = rows.length > 0 ? Object.keys(rows[0]) : ['date', 'type', 'amount'];
    const escapeCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csvLines = [
      headers.join(','),
      ...rows.map((r) => headers.map((h) => escapeCsv(r[h])).join(',')),
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hisab-khata-${scope}.csv"`);
    res.send(`\uFEFF${csvLines.join('\n')}`);
  } catch (err) {
    next(err);
  }
});

export default router;
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
