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
