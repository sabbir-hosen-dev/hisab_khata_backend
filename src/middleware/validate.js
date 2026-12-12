<<<<<<< HEAD
// validate({ body, query }) replaces req.body/req.query with parsed (typed, stripped) values.
export const validate = (schemas) => (req, _res, next) => {
  try {
    if (schemas.body) req.body = schemas.body.parse(req.body ?? {})
    if (schemas.query) req.query = schemas.query.parse(req.query ?? {})
    next()
  } catch (e) { next(e) }
=======
import { ObjectId } from 'mongodb';

export function toObjectId(id, label = 'ID') {
  if (!id || !ObjectId.isValid(String(id))) {
    const err = new Error(`সঠিক ${label} প্রদান করুন।`);
    err.statusCode = 400;
    throw err;
  }
  return new ObjectId(String(id));
}

export function parsePositiveAmount(raw, label = 'টাকার পরিমাণ') {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    const err = new Error(`${label} শূন্যের চেয়ে বেশি হতে হবে।`);
    err.statusCode = 400;
    throw err;
  }
  return Math.round(num * 100) / 100;
}

export function parseNonNegativeAmount(raw, label = 'টাকার পরিমাণ') {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    const err = new Error(`${label} ঋণাত্মক হতে পারবে না।`);
    err.statusCode = 400;
    throw err;
  }
  return Math.round(num * 100) / 100;
}

export function cleanString(val, maxLen = 500) {
  if (val === undefined || val === null) return '';
  return String(val).trim().slice(0, maxLen);
}

export function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

export function currentTimeStr() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
}
