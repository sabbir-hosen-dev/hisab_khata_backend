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
