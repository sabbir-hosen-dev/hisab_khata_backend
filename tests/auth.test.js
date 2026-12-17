import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyAuthError } from '../src/lib/authErrors.js'
import { buildUserUpsert, DEFAULT_NAME } from '../src/lib/userSync.js'

test('only real token problems answer 401 (so the client does not sign users out)', () => {
  assert.deepEqual(classifyAuthError({ code: 'auth/id-token-expired' }).status, 401)
  assert.equal(classifyAuthError({ code: 'auth/id-token-expired' }).code, 'TOKEN_EXPIRED')
  assert.equal(classifyAuthError({ code: 'auth/id-token-revoked' }).status, 401)
  assert.equal(classifyAuthError({ code: 'auth/argument-error' }).code, 'INVALID_TOKEN')
  assert.equal(classifyAuthError({ code: 'auth/user-not-found' }).status, 401)
})
test('disabled account -> 403 ACCOUNT_DISABLED', () => {
  const c = classifyAuthError({ code: 'auth/user-disabled' })
  assert.equal(c.status, 403); assert.equal(c.code, 'ACCOUNT_DISABLED')
})
test('server-side/config/network failures -> 503, never 401', () => {
  for (const e of [{ code: 'auth/invalid-credential' }, { code: 'app/invalid-credential' }, { code: 'auth/internal-error' }, { name: 'FetchError', message: 'ENOTFOUND' }, new Error('boom'), undefined, null]) {
    const c = classifyAuthError(e)
    assert.equal(c.status, 503); assert.equal(c.code, 'AUTH_UNAVAILABLE')
  }
})

const NOW = new Date('2026-12-16T00:00:00Z')
test('upsert: filter is the verified uid; createdAt only on insert', () => {
  const u = buildUserUpsert({ uid: 'U1', email: 'a@b.com', name: '', picture: '' }, undefined, NOW)
  assert.deepEqual(u.filter, { _id: 'U1' })
  assert.equal(u.update.$setOnInsert.createdAt, NOW)
  assert.equal(u.update.$set.createdAt, undefined)
  assert.equal(u.update.$set.email, 'a@b.com')
})
test('upsert without fullName: name falls back to token name, then email prefix, then default; existing name never overwritten', () => {
  assert.equal(buildUserUpsert({ uid: 'U', email: 'x@y.com', name: 'Tok Name' }, undefined, NOW).update.$setOnInsert.fullName, 'Tok Name')
  assert.equal(buildUserUpsert({ uid: 'U', email: 'x@y.com', name: '' }, undefined, NOW).update.$setOnInsert.fullName, 'x')
  assert.equal(buildUserUpsert({ uid: 'U', email: '', name: '' }, undefined, NOW).update.$setOnInsert.fullName, DEFAULT_NAME)
  assert.equal(buildUserUpsert({ uid: 'U', email: 'x@y.com' }, undefined, NOW).update.$set.fullName, undefined)
})
test('upsert with signup fullName: set via $set (not both operators), updatedAt maintained', () => {
  const u = buildUserUpsert({ uid: 'U', email: 'x@y.com', name: 'ignored' }, 'করিম', NOW)
  assert.equal(u.update.$set.fullName, 'করিম'); assert.equal(u.update.$set.updatedAt, NOW)
  assert.equal(u.update.$setOnInsert.fullName, undefined); assert.equal(u.update.$setOnInsert.updatedAt, undefined)
  // Mongo rejects the same path in $set and $setOnInsert
  const both = Object.keys(u.update.$set).filter((k) => k in u.update.$setOnInsert)
  assert.deepEqual(both, [])
})
test('upsert: no field is ever in both operators (no-fullName case)', () => {
  const u = buildUserUpsert({ uid: 'U', email: 'x@y.com' }, undefined, NOW)
  assert.deepEqual(Object.keys(u.update.$set).filter((k) => k in u.update.$setOnInsert), [])
})
