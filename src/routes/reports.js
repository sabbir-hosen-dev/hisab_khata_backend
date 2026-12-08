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
