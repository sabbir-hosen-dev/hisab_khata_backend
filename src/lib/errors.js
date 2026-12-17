import { ZodError } from 'zod'
export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details }
}
export const bad = (m, code = 'BAD_REQUEST') => new ApiError(400, code, m)
export const forbidden = (m = 'এই কাজের অনুমতি নেই।') => new ApiError(403, 'FORBIDDEN', m)
export const notFound = (m = 'তথ্য পাওয়া যায়নি।') => new ApiError(404, 'NOT_FOUND', m)
export const conflict = (m, code = 'CONFLICT') => new ApiError(409, code, m)
export const unprocessable = (m, code = 'UNPROCESSABLE') => new ApiError(422, code, m)
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)

export function errorHandler(err, req, res, _next) {
  if (err instanceof ApiError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } })
  if (err instanceof ZodError) {
    const first = err.issues[0]
    return res.status(400).json({ error: { code: 'VALIDATION', message: first?.message || 'তথ্য সঠিক নয়।', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } })
  }
  if (err?.code === 11000) return res.status(409).json({ error: { code: 'DUPLICATE', message: 'এই তথ্য আগেই সংরক্ষিত হয়েছে।' } })
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'ডেটা অনেক বড়।' } })
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: 'অবৈধ JSON।' } })
  if (['MongoServerSelectionError', 'MongoNetworkError', 'MongoNetworkTimeoutError', 'MongoNotConnectedError'].includes(err?.name) || err?.message === 'Database not connected') {
    console.error('[db]', req.method, req.originalUrl, err?.name, err?.message)
    return res.status(503).json({ error: { code: 'DB_UNAVAILABLE', message: 'ডাটাবেসে সংযোগ করা যায়নি। কিছুক্ষণ পরে আবার চেষ্টা করুন।' } })
  }
  console.error('[error]', req.method, req.originalUrl, err?.stack || err)
  return res.status(500).json({ error: { code: 'INTERNAL', message: 'সার্ভারে সমস্যা হয়েছে। আবার চেষ্টা করুন।' } })
}
