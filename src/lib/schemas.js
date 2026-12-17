import { z } from 'zod'
import { round2 } from './util.js'
export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'তারিখ সঠিক নয়')
export const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'সময় সঠিক নয়')
export const amount = z.coerce.number({ invalid_type_error: 'টাকার পরিমাণ সঠিক নয়' }).positive('টাকার পরিমাণ ০-এর বেশি হতে হবে').max(1e10, 'পরিমাণ অনেক বেশি').transform(round2)
export const money0 = z.coerce.number().min(-1e10).max(1e10).transform(round2) // may be 0 or negative (opening balance)
export const idStr = z.string().trim().min(1).max(100)
export const clientId = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/, 'অবৈধ ID')
export const text = (max = 200) => z.string().trim().max(max)
export const httpsUrl = z.string().trim().max(600).refine((v) => v === '' || /^https:\/\//.test(v), 'ছবির লিংক https হতে হবে')
export const pageQuery = { page: z.coerce.number().int().min(1).max(10000).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }
export const RANGE_QUERY = { from: dateStr.optional(), to: dateStr.optional() }
