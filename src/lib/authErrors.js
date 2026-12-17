// Dependency-free (unit-testable without firebase-admin).
// Only genuine token problems may answer 401: the frontend treats a 401 as "session is over" and signs the user out.
// Server-side problems (bad Admin credentials, Google cert fetch failing, revocation lookup failing) must be 503.
export function classifyAuthError(e) {
  const code = e?.code || ''
  if (code === 'auth/id-token-expired') return { status: 401, code: 'TOKEN_EXPIRED', message: 'সেশনের মেয়াদ শেষ। আবার চেষ্টা করুন।' }
  if (code === 'auth/id-token-revoked') return { status: 401, code: 'TOKEN_REVOKED', message: 'সেশন বাতিল হয়েছে। আবার লগইন করুন।' }
  if (code === 'auth/user-disabled') return { status: 403, code: 'ACCOUNT_DISABLED', message: 'এই অ্যাকাউন্ট নিষ্ক্রিয় করা হয়েছে।' }
  if (code === 'auth/user-not-found' || code === 'auth/argument-error' || code === 'auth/invalid-id-token') return { status: 401, code: 'INVALID_TOKEN', message: 'অবৈধ সেশন। আবার লগইন করুন।' }
  return { status: 503, code: 'AUTH_UNAVAILABLE', message: 'লগইন যাচাইয়ের সার্ভিস এই মুহূর্তে পাওয়া যাচ্ছে না। কিছুক্ষণ পরে আবার চেষ্টা করুন।' }
}
