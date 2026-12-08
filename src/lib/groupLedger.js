const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * Computes exact splits in BDT (2 decimal places) so the sum always matches totalAmount.
 */
export function computeExpenseSplits({ amount, splitMethod = 'equal', participants = [], customSplits = [] }) {
  const total = round2(amount);
  if (total <= 0) {
    const err = new Error('খরচের পরিমাণ শূন্যের চেয়ে বেশি হতে হবে।');
    err.statusCode = 400;
    throw err;
  }

  if (splitMethod === 'equal') {
    const uniqueUids = Array.from(new Set(participants.map((p) => String(p)))).filter(Boolean);
    if (uniqueUids.length === 0) {
      const err = new Error('অন্তত একজন অংশগ্রহণকারী সদস্য নির্বাচন করুন।');
      err.statusCode = 400;
      throw err;
    }

    const totalCents = Math.round(total * 100);
    const baseCents = Math.floor(totalCents / uniqueUids.length);
    let remainder = totalCents - baseCents * uniqueUids.length;

    return uniqueUids.map((uid) => {
      const extra = remainder > 0 ? 1 : 0;
      if (remainder > 0) remainder -= 1;
      return {
        uid,
        shareAmount: (baseCents + extra) / 100,
      };
    });
  }

  if (splitMethod === 'custom') {
    if (!Array.isArray(customSplits) || customSplits.length === 0) {
      const err = new Error('কাস্টম ভাগের তথ্য প্রদান করুন।');
      err.statusCode = 400;
      throw err;
    }
    const normalized = customSplits
      .map((s) => ({
        uid: String(s.uid || ''),
        shareAmount: round2(s.shareAmount ?? s.amount ?? 0),
      }))
      .filter((s) => s.uid && s.shareAmount > 0);

    const sum = round2(normalized.reduce((acc, s) => acc + s.shareAmount, 0));
    if (Math.abs(sum - total) > 0.01) {
      const err = new Error(`খরচের ভাগের যোগফল (${sum}) মোট খরচের (${total}) সমান নয়।`);
      err.statusCode = 400;
      throw err;
    }
    return normalized;
  }

  if (splitMethod === 'percentage') {
    if (!Array.isArray(customSplits) || customSplits.length === 0) {
      const err = new Error('শতাংশ (Percentage) ভাগের তথ্য প্রদান করুন।');
      err.statusCode = 400;
      throw err;
    }

    const valid = customSplits
      .map((s) => ({
        uid: String(s.uid || ''),
        percentage: Number(s.percentage || 0),
      }))
      .filter((s) => s.uid && s.percentage > 0);

    const pctSum = round2(valid.reduce((acc, s) => acc + s.percentage, 0));
    if (Math.abs(pctSum - 100) > 0.05) {
      const err = new Error(`শতাংশের যোগফল ১০০% হতে হবে (বর্তমানে ${pctSum}%)।`);
      err.statusCode = 400;
      throw err;
    }

    let allocated = 0;
    return valid.map((item, idx) => {
      if (idx === valid.length - 1) {
        return {
          uid: item.uid,
          percentage: item.percentage,
          shareAmount: round2(total - allocated),
        };
      }
      const share = round2((total * item.percentage) / 100);
      allocated = round2(allocated + share);
      return {
        uid: item.uid,
        percentage: item.percentage,
        shareAmount: share,
      };
    });
  }

  const err = new Error('অবৈধ স্প্লিট পদ্ধতি।');
  err.statusCode = 400;
  throw err;
}

/**
 * Auditable Double-Entry Style Group Accounting Engine:
 * - Keeps Group Wallet strictly separate from Member-to-Member personal pocket debts.
 * - Wallet Balance = Total Deposits - Total Withdrawals - Wallet Expenses + Refunds
 * - Member Net Position (Personal Pocket Ledger):
 *     + Personal Pocket Expenses Paid by Member
 *     - Member's Allocated Share of Personal Pocket Expenses
 *     + Settlements Paid by Member (reduces debt)
 *     - Settlements Received by Member (reduces receivable)
 */
export function calculateGroupAccounting({ members = [], transactions = [], settlements = [] }) {
  let totalDeposits = 0;
  let totalWithdrawals = 0;
  let totalWalletExpenses = 0;
  let totalPersonalExpenses = 0;
  let totalRefunds = 0;

  const memberMap = new Map();
  for (const m of members) {
    memberMap.set(m.uid, {
      uid: m.uid,
      name: m.name || 'সদস্য',
      photoURL: m.photoURL || '',
      role: m.role || 'member',
      status: m.status || 'active',
      totalDeposited: 0,
      totalWithdrawn: 0,
      personalPaid: 0,
      totalExpenseShare: 0,
      personalExpenseShare: 0,
      settlementPaid: 0,
      settlementReceived: 0,
      netBalance: 0, // > 0 means will receive; < 0 means owes
    });
  }

  const ensureMember = (uid) => {
    if (!memberMap.has(uid)) {
      memberMap.set(uid, {
        uid,
        name: 'প্রাক্তন সদস্য',
        photoURL: '',
        role: 'member',
        status: 'removed',
        totalDeposited: 0,
        totalWithdrawn: 0,
        personalPaid: 0,
        totalExpenseShare: 0,
        personalExpenseShare: 0,
        settlementPaid: 0,
        settlementReceived: 0,
        netBalance: 0,
      });
    }
    return memberMap.get(uid);
  };

  for (const tx of transactions) {
    if (tx.deletedAt) continue;
    const amt = round2(tx.amount);

    if (tx.type === 'deposit') {
      totalDeposits = round2(totalDeposits + amt);
      if (tx.paidByUid) {
        const m = ensureMember(tx.paidByUid);
        m.totalDeposited = round2(m.totalDeposited + amt);
      }
    } else if (tx.type === 'withdrawal') {
      totalWithdrawals = round2(totalWithdrawals + amt);
      if (tx.paidByUid) {
        const m = ensureMember(tx.paidByUid);
        m.totalWithdrawn = round2(m.totalWithdrawn + amt);
      }
    } else if (tx.type === 'refund') {
      totalRefunds = round2(totalRefunds + amt);
    } else if (tx.type === 'expense') {
      const splits = Array.isArray(tx.splits) ? tx.splits : [];
      if (tx.paidSource === 'wallet') {
        totalWalletExpenses = round2(totalWalletExpenses + amt);
        for (const sp of splits) {
          const m = ensureMember(sp.uid);
          m.totalExpenseShare = round2(m.totalExpenseShare + round2(sp.shareAmount));
        }
      } else {
        // Paid from a member's personal pocket
        totalPersonalExpenses = round2(totalPersonalExpenses + amt);
        if (tx.paidByUid) {
          const payer = ensureMember(tx.paidByUid);
          payer.personalPaid = round2(payer.personalPaid + amt);
          payer.netBalance = round2(payer.netBalance + amt);
        }
        for (const sp of splits) {
          const share = round2(sp.shareAmount);
          const m = ensureMember(sp.uid);
          m.totalExpenseShare = round2(m.totalExpenseShare + share);
          m.personalExpenseShare = round2(m.personalExpenseShare + share);
          m.netBalance = round2(m.netBalance - share);
        }
      }
    }
  }

  for (const st of settlements) {
    const amt = round2(st.amount);
    if (st.payerUid) {
      const payer = ensureMember(st.payerUid);
      payer.settlementPaid = round2(payer.settlementPaid + amt);
      payer.netBalance = round2(payer.netBalance + amt);
    }
    if (st.receiverUid) {
      const receiver = ensureMember(st.receiverUid);
      receiver.settlementReceived = round2(receiver.settlementReceived + amt);
      receiver.netBalance = round2(receiver.netBalance - amt);
    }
  }

  const walletBalance = round2(totalDeposits - totalWithdrawals - totalWalletExpenses + totalRefunds);
  const totalGroupExpenses = round2(totalWalletExpenses + totalPersonalExpenses);

  const memberSummaries = Array.from(memberMap.values()).map((m) => ({
    ...m,
    netBalance: Math.abs(m.netBalance) < 0.01 ? 0 : round2(m.netBalance),
    toReceive: m.netBalance > 0.01 ? round2(m.netBalance) : 0,
    toPay: m.netBalance < -0.01 ? round2(Math.abs(m.netBalance)) : 0,
  }));

  // Simplified Debt Resolution (Greedy Two-Pointer)
  const debtors = memberSummaries
    .filter((m) => m.netBalance < -0.01)
    .map((m) => ({ uid: m.uid, name: m.name, amount: round2(Math.abs(m.netBalance)) }))
    .sort((a, b) => b.amount - a.amount);

  const creditors = memberSummaries
    .filter((m) => m.netBalance > 0.01)
    .map((m) => ({ uid: m.uid, name: m.name, amount: round2(m.netBalance) }))
    .sort((a, b) => b.amount - a.amount);

  const suggestedSettlements = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const d = debtors[i];
    const c = creditors[j];
    const payAmt = round2(Math.min(d.amount, c.amount));
    if (payAmt > 0) {
      suggestedSettlements.push({
        fromUid: d.uid,
        fromName: d.name,
        toUid: c.uid,
        toName: c.name,
        amount: payAmt,
      });
    }
    d.amount = round2(d.amount - payAmt);
    c.amount = round2(c.amount - payAmt);
    if (d.amount <= 0.01) i += 1;
    if (c.amount <= 0.01) j += 1;
  }

  const outstandingSettlementTotal = round2(
    suggestedSettlements.reduce((sum, s) => sum + s.amount, 0)
  );

  return {
    walletBalance,
    totalDeposits,
    totalWithdrawals,
    totalRefunds,
    totalWalletExpenses,
    totalPersonalExpenses,
    totalGroupExpenses,
    outstandingSettlementTotal,
    members: memberSummaries,
    suggestedSettlements,
  };
}
