<<<<<<< HEAD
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
=======
import fs from 'node:fs';
import path from 'node:path';
import admin from 'firebase-admin';
import { env } from './env.js';

let firebaseInitialized = false;

export function initFirebaseAdmin() {
  if (firebaseInitialized || admin.apps.length > 0) {
    firebaseInitialized = true;
    return admin;
  }

  let credential = null;

  if (env.firebaseServiceAccountPath) {
    const resolved = path.resolve(env.firebaseServiceAccountPath);
    if (fs.existsSync(resolved)) {
      const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      credential = admin.credential.cert(raw);
    }
  }

  if (!credential && env.firebaseProjectId && env.firebaseClientEmail && env.firebasePrivateKey) {
    credential = admin.credential.cert({
      projectId: env.firebaseProjectId,
      clientEmail: env.firebaseClientEmail,
      privateKey: env.firebasePrivateKey,
    });
  }

  if (credential) {
    admin.initializeApp({ credential });
    firebaseInitialized = true;
    console.log('[Firebase Admin] Initialized for Auth token verification (Firestore disabled).');
  } else if (env.allowDevAuthBypass) {
    console.warn('[Firebase Admin] Credentials not found; running with ALLOW_DEV_AUTH_BYPASS=true.');
  } else {
    console.warn(
      '[Firebase Admin] No credentials configured. Set FIREBASE_SERVICE_ACCOUNT_PATH or FIREBASE_* env vars.'
    );
  }

  return admin;
}

export async function verifyIdToken(idToken) {
  if (env.allowDevAuthBypass && idToken.startsWith('dev:')) {
    const [, uid = 'dev-user-1', email = 'dev@hisabkhata.local', name = 'Dev User'] = idToken.split(':');
    return { uid, email, name, picture: '' };
  }

  if (!firebaseInitialized && admin.apps.length === 0) {
    initFirebaseAdmin();
  }

  if (admin.apps.length === 0) {
    const err = new Error('Firebase Admin SDK is not configured on the server.');
    err.statusCode = 500;
    throw err;
  }

  const decoded = await admin.auth().verifyIdToken(idToken);
  return {
    uid: decoded.uid,
    email: decoded.email || '',
    name: decoded.name || '',
    picture: decoded.picture || '',
    emailVerified: Boolean(decoded.email_verified),
  };
}
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
