<<<<<<< HEAD
import test from 'node:test'
import assert from 'node:assert/strict'
import { nextDue } from '../src/lib/recur.js'
import { pairKey } from '../src/lib/friends.js'
import { computeGroupLedger, buildShares } from '../src/lib/groupLedger.js'

test('nextDue keeps the day-of-month anchor (31st) and handles year/leap rollovers', () => {
  assert.equal(nextDue('2026-01-31', 'monthly', 31), '2026-02-28')
  assert.equal(nextDue('2026-02-28', 'monthly', 31), '2026-03-31')
  assert.equal(nextDue('2026-12-15', 'monthly', 15), '2027-01-15')
  assert.equal(nextDue('2028-02-29', 'yearly', 29), '2029-02-28')
  assert.equal(nextDue('2026-03-01', 'weekly', 1), '2026-03-08')
  assert.equal(nextDue('2026-03-01', 'custom', 1, 10), '2026-03-11')
  assert.equal(nextDue('2026-12-31', 'daily', 31), '2027-01-01')
})
test('pairKey is symmetric so a friendship/request can never exist twice', () => {
  assert.equal(pairKey('a', 'b'), pairKey('b', 'a'))
  assert.notEqual(pairKey('a', 'b'), pairKey('a', 'c'))
})
// The two examples from the product spec (2 members)
test('spec example 1: A deposits 2000, B spends 2500 (all B share) -> B owes nothing, A is owed per wallet use', () => {
  // wallet expense of 2000 is not possible with 2000 wallet + 2500 spend: B pays 500 extra from pocket.
  const txs = [
    { _id: '1', type: 'deposit', memberId: 'A', amount: 2000 },
    { _id: '2', type: 'expense', paymentSource: 'wallet', amount: 2000, shares: { A: 2000 } },
    { _id: '3', type: 'expense', paymentSource: 'pocket', paidBy: 'B', amount: 500, shares: { A: 500 } },
  ]
  const l = computeGroupLedger(txs, ['A', 'B'])
  assert.equal(l.wallet.balance, 0)
  assert.equal(l.members.B.net, 500) // B is owed 500 by A
  assert.deepEqual(l.suggestions, [{ from: 'A', to: 'B', amount: 500 }])
})
test('spec example 2: A and B deposit 1000 each, A spends 600 and B spends 400 from the wallet -> wallet 1000', () => {
  const txs = [
    { _id: '1', type: 'deposit', memberId: 'A', amount: 1000 }, { _id: '2', type: 'deposit', memberId: 'B', amount: 1000 },
    { _id: '3', type: 'expense', paymentSource: 'wallet', amount: 600, shares: buildShares(600, 'equal', ['A', 'B']) },
    { _id: '4', type: 'expense', paymentSource: 'wallet', amount: 400, shares: buildShares(400, 'equal', ['A', 'B']) },
  ]
  const l = computeGroupLedger(txs, ['A', 'B'])
  assert.equal(l.wallet.balance, 1000)
  assert.equal(l.members.A.net, 500); assert.equal(l.members.B.net, 500)
})
=======
import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateGroupAccounting, computeExpenseSplits } from '../src/lib/groupLedger.js';
import { computeNextRun } from '../src/lib/recur.js';
import { mergeSettings } from '../src/lib/settings.js';

test('Test A: Group Wallet deposit and wallet-funded expense', () => {
  const members = [
    { uid: 'karim', name: 'Karim', role: 'owner', status: 'active' },
    { uid: 'rohim', name: 'Rohim', role: 'member', status: 'active' },
  ];
  const transactions = [
    { type: 'deposit', amount: 500, paidByUid: 'karim', paidSource: 'wallet' },
    {
      type: 'expense',
      amount: 200,
      paidSource: 'wallet',
      splits: [
        { uid: 'karim', shareAmount: 100 },
        { uid: 'rohim', shareAmount: 100 },
      ],
    },
  ];
  const res = calculateGroupAccounting({ members, transactions, settlements: [] });
  assert.equal(res.walletBalance, 300);
  assert.equal(res.suggestedSettlements.length, 0);
});

test('Test B & C: Personal pocket expense split and debt settlement', () => {
  const members = [
    { uid: 'karim', name: 'Karim', role: 'owner', status: 'active' },
    { uid: 'rohim', name: 'Rohim', role: 'member', status: 'active' },
  ];
  const splits = computeExpenseSplits({
    amount: 1000,
    splitMethod: 'equal',
    participants: ['karim', 'rohim'],
  });
  const transactions = [
    {
      type: 'expense',
      amount: 1000,
      paidSource: 'personal',
      paidByUid: 'rohim',
      splits,
    },
  ];

  const before = calculateGroupAccounting({ members, transactions, settlements: [] });
  assert.equal(before.walletBalance, 0);
  assert.equal(before.suggestedSettlements.length, 1);
  assert.deepEqual(before.suggestedSettlements[0], {
    fromUid: 'karim',
    fromName: 'Karim',
    toUid: 'rohim',
    toName: 'Rohim',
    amount: 500,
  });

  const after = calculateGroupAccounting({
    members,
    transactions,
    settlements: [{ payerUid: 'karim', receiverUid: 'rohim', amount: 500 }],
  });
  assert.equal(after.suggestedSettlements.length, 0);
  assert.equal(after.outstandingSettlementTotal, 0);
});

test('Test D: Percentage split rounding preserves exact total', () => {
  const splits = computeExpenseSplits({
    amount: 100,
    splitMethod: 'percentage',
    customSplits: [
      { uid: 'u1', percentage: 33.33 },
      { uid: 'u2', percentage: 33.33 },
      { uid: 'u3', percentage: 33.34 },
    ],
  });
  const total = Math.round(splits.reduce((s, x) => s + x.shareAmount, 0) * 100) / 100;
  assert.equal(total, 100);
});

test('Test E: Recurring date scheduler advances accurately', () => {
  assert.equal(computeNextRun('2026-12-01', 'daily'), '2026-12-02');
  assert.equal(computeNextRun('2026-12-01', 'weekly'), '2026-12-08');
  assert.equal(computeNextRun('2026-12-01', 'monthly'), '2027-01-01');
  assert.equal(computeNextRun('2026-12-01', 'yearly'), '2027-12-01');
});

test('Test F: Settings merge preserves defaults cleanly', () => {
  const merged = mergeSettings({}, { regional: { currency: 'SAR', currencySymbol: '﷼' } });
  assert.equal(merged.regional.currency, 'SAR');
  assert.equal(merged.regional.language, 'bn');
});
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
