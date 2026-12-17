// Usage: npm run check:firebase   (prints the REAL reason Firebase Admin fails; never prints secrets)
import 'dotenv/config'
import { firebaseAuth } from '../src/config/firebase.js'
const show = (label, e) => console.log(`FAIL ${label}\n  code:    ${e?.code || e?.name}\n  message: ${String(e?.message || e).split('\n')[0]}`)
console.log('project (env):', process.env.FIREBASE_PROJECT_ID || '(from service-account JSON)')
console.log('server time  :', new Date().toISOString(), '(must match real UTC time)')
try { await firebaseAuth().listUsers(1); console.log('OK   Admin credentials + Identity Toolkit API (needed for CHECK_REVOKED=true)') } catch (e) { show('listUsers / revocation lookup', e) }
try { await firebaseAuth().verifyIdToken('x.y.z') } catch (e) {
  console.log(e?.code === 'auth/argument-error' ? 'OK   token verifier loads (rejects a fake token as expected)' : '')
  if (e?.code !== 'auth/argument-error') show('verifyIdToken (fake token)', e)
}
process.exit(0)
