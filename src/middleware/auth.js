import { firebaseAuth } from '../config/firebase.js'
import { env } from '../config/env.js'
import { ApiError } from '../lib/errors.js'

// Identity comes ONLY from a verified Firebase ID token. A userId sent by the client is never trusted.
export async function requireAuth(req, _res, next) {
  try {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '')
    if (!m) throw new ApiError(401, 'UNAUTHENTICATED', 'লগইন প্রয়োজন।')
    let d
    try { d = await firebaseAuth().verifyIdToken(m[1], env.checkRevoked) } catch (e) {
      const expired = e?.code === 'auth/id-token-expired'
      throw new ApiError(401, expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN', expired ? 'সেশনের মেয়াদ শেষ। আবার চেষ্টা করুন।' : 'অবৈধ বা বাতিল সেশন। আবার লগইন করুন।')
    }
    req.user = { uid: d.uid, email: (d.email || '').toLowerCase(), name: d.name || '', picture: d.picture || '', emailVerified: !!d.email_verified, authTime: d.auth_time, provider: d.firebase?.sign_in_provider || '' }
    next()
  } catch (e) { next(e) }
}
