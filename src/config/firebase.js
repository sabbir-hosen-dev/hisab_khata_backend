import admin from 'firebase-admin'
let app
function credential() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) return JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8'))
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
  return { projectId: process.env.FIREBASE_PROJECT_ID, clientEmail: process.env.FIREBASE_CLIENT_EMAIL, privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n') }
}
export function firebaseAdmin() {
  if (!app) app = admin.initializeApp({ credential: admin.credential.cert(credential()) })
  return admin
}
export const firebaseAuth = () => firebaseAdmin().auth(app)
