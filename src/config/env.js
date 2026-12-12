<<<<<<< HEAD
import 'dotenv/config'
const bool = (v, d) => (v === undefined || v === '' ? d : String(v).toLowerCase() === 'true')
export const env = {
  port: Number(process.env.PORT || 8080),
  isProd: process.env.NODE_ENV === 'production',
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  mongoUri: process.env.MONGODB_URI || '',
  mongoDb: process.env.MONGODB_DB || 'hisab_khata',
  useTx: bool(process.env.MONGO_USE_TRANSACTIONS, true),
  checkRevoked: bool(process.env.CHECK_REVOKED, true),
  rateWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60000),
  rateMax: Number(process.env.RATE_LIMIT_MAX || 300),
}
export function assertEnv() {
  const missing = []
  if (!env.mongoUri) missing.push('MONGODB_URI')
  const hasFb = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || process.env.FIREBASE_SERVICE_ACCOUNT_JSON || (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
  if (!hasFb) missing.push('FIREBASE_SERVICE_ACCOUNT_BASE64 (or JSON / PROJECT_ID+CLIENT_EMAIL+PRIVATE_KEY)')
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`)
}
=======
import dotenv from 'dotenv';

dotenv.config();

const parseOrigins = (raw) => {
  if (!raw || raw.trim() === '*') return '*';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
};

export const env = {
  port: Number(process.env.PORT || 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  mongodbUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017',
  mongodbDbName: process.env.MONGODB_DB_NAME || 'hisab_khata',
  corsOrigins: parseOrigins(process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:3000'),
  firebaseServiceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '',
  firebaseProjectId: process.env.FIREBASE_PROJECT_ID || '',
  firebaseClientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
  firebasePrivateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
  allowDevAuthBypass: process.env.ALLOW_DEV_AUTH_BYPASS === 'true',
};
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
