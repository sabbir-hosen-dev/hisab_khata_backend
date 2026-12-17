import crypto from 'node:crypto'
export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
export const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export function rand(len, alphabet = ALPHA) {
  const b = crypto.randomBytes(len)
  return Array.from(b, (x) => alphabet[x % alphabet.length]).join('')
}
export function newId(prefix = 'ID') {
  const d = new Date()
  const stamp = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  return `${prefix}-${stamp}-${rand(8)}`
}
export const newCode = () => rand(8)
export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
// Strips undefined so request bodies can never inject unexpected keys/operators.
export const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
export function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out)
    else out[key] = v
  }
  return out
}
export function deepMerge(base, patch) {
  const out = { ...base }
  for (const [k, v] of Object.entries(patch || {})) out[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof base?.[k] === 'object' && base[k] !== null ? deepMerge(base[k], v) : v
  return out
}
export const pageParams = (q) => { const limit = Math.min(100, Math.max(1, Number(q.limit) || 25)); const page = Math.max(1, Number(q.page) || 1); return { limit, page, skip: (page - 1) * limit } }
