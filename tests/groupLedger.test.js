import test from 'node:test'
import assert from 'node:assert/strict'
import { computeGroupLedger, buildShares, maxSettlement, GROUP_TX_TYPES } from '../src/lib/groupLedger.js'

const dep = (id, memberId, amount) => ({ _id: id, type: 'deposit', memberId, amount })
const exp = (id, amount, source, paidBy, shares) => ({ _id: id, type: 'expense', amount, paymentSource: source, paidBy, shares })

test('A: wallet = deposits - wallet expenses (Karim 500, Rohim spends 200)', () => {
  const l = computeGroupLedger([dep('1', 'K', 500), exp('2', 200, 'wallet', 'R', { K: 100, R: 100 })], ['K', 'R'])
  assert.equal(l.wallet.balance, 300)
  assert.equal(l.members.K.deposited, 500)
})
test('B: personal pocket expense does not reduce wallet; Karim owes Rohim 500', () => {
  const l = computeGroupLedger([exp('1', 1000, 'pocket', 'R', buildShares(1000, 'equal', ['K', 'R']))], ['K', 'R'])
  assert.equal(l.wallet.balance, 0)
  assert.equal(l.members.R.net, 500)
  assert.equal(l.members.K.net, -500)
  assert.deepEqual(l.suggestions, [{ from: 'K', to: 'R', amount: 500 }])
})
test('C: settlement clears the debt (partial then full)', () => {
  const base = [exp('1', 1000, 'pocket', 'R', { K: 500, R: 500 })]
  let l = computeGroupLedger([...base, { _id: '2', type: 'settlement', payerId: 'K', receiverId: 'R', amount: 200 }], ['K', 'R'])
  assert.equal(l.members.K.net, -300)
  l = computeGroupLedger([...base, { _id: '2', type: 'settlement', payerId: 'K', receiverId: 'R', amount: 500 }], ['K', 'R'])
  assert.equal(l.members.K.net, 0); assert.equal(l.members.R.net, 0); assert.equal(l.suggestions.length, 0); assert.equal(l.outstanding, 0)
})
test('D: three members, unequal deposits, custom + equal split, sum of nets equals wallet', () => {
  const txs = [dep('1', 'A', 3000), dep('2', 'B', 1000), exp('3', 900, 'wallet', 'A', buildShares(900, 'equal', ['A', 'B', 'C'])), exp('4', 600, 'pocket', 'C', buildShares(600, 'custom', ['A', 'B', 'C'], { A: 100, B: 200, C: 300 })), { _id: '5', type: 'withdrawal', memberId: 'B', amount: 100 }]
  const l = computeGroupLedger(txs, ['A', 'B', 'C'])
  const sumNet = Object.values(l.members).reduce((s, m) => s + m.net, 0)
  assert.equal(Math.round(sumNet * 100) / 100, l.wallet.balance)
  assert.equal(l.wallet.balance, 3000 + 1000 - 100 - 900)
})
test('E: independent groups never share balances', () => {
  const g1 = computeGroupLedger([dep('1', 'K', 500)], ['K'])
  const g2 = computeGroupLedger([dep('1', 'K', 70)], ['K'])
  assert.equal(g1.wallet.balance, 500); assert.equal(g2.wallet.balance, 70)
})
test('voided transactions are ignored (edit/delete recalculates)', () => {
  const l = computeGroupLedger([dep('1', 'K', 500), { ...dep('2', 'K', 999), status: 'voided' }], ['K'])
  assert.equal(l.wallet.balance, 500)
})
test('refund returns money to wallet and reduces shares; adjustment only moves a member position', () => {
  const l = computeGroupLedger([dep('1', 'A', 1000), exp('2', 400, 'wallet', 'A', { A: 200, B: 200 }), { _id: '3', type: 'refund', amount: 100, shares: { A: 50, B: 50 } }, { _id: '4', type: 'adjustment', memberId: 'B', amount: 20, direction: 'plus' }], ['A', 'B'])
  assert.equal(l.wallet.balance, 1000 - 400 + 100)
  assert.equal(l.members.B.net, -150 + 20)
})
test('buildShares rounding keeps the exact total; percent and custom validation', () => {
  const s = buildShares(100, 'equal', ['A', 'B', 'C'])
  assert.equal(Math.round(Object.values(s).reduce((a, b) => a + b, 0) * 100) / 100, 100)
  assert.deepEqual(buildShares(1000, 'percent', ['K', 'R'], { K: 40, R: 60 }), { K: 400, R: 600 })
  assert.throws(() => buildShares(100, 'percent', ['A', 'B'], { A: 60, B: 30 }), /PERCENT_TOTAL/)
  assert.throws(() => buildShares(100, 'custom', ['A', 'B'], { A: 60, B: 30 }), /SHARE_TOTAL/)
})
test('maxSettlement caps payment at outstanding amount', () => {
  const l = computeGroupLedger([exp('1', 1000, 'pocket', 'R', { K: 500, R: 500 })], ['K', 'R'])
  assert.equal(maxSettlement(l, 'K', 'R'), 500)
  assert.equal(maxSettlement(l, 'R', 'K'), 0)
  assert.ok(GROUP_TX_TYPES.includes('refund'))
})
