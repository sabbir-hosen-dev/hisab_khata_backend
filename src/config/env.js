import fs from "node:fs";
import "dotenv/config";
const bool = (v, d) =>
  v === undefined || v === "" ? d : String(v).toLowerCase() === "true";
export const env = {
  isProd: process.env.NODE_ENV === "production",
  port: Number(process.env.PORT || 4000),
  corsOrigins: (process.env.CORS_ORIGINS || "http://localhost:5173")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean),
  mongoUri: process.env.MONGODB_URI || "",
  mongoDb: process.env.MONGODB_DB || "hisab_khata",
  useTx: bool(process.env.MONGO_USE_TRANSACTIONS, true),
  checkRevoked: bool(process.env.CHECK_REVOKED, true),
  rateWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60000),
  rateMax: Number(process.env.RATE_LIMIT_MAX || 300),
};
export function assertEnv() {
  const missing = [];
  if (!env.mongoUri) missing.push("MONGODB_URI");
  const hasFb =
    process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 ||
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    fs.existsSync(
      process.env.FIREBASE_SERVICE_ACCOUNT_FILE ||
        "/etc/secrets/serviceAccount.json",
    ) ||
    (process.env.FIREBASE_PROJECT_ID &&
      process.env.FIREBASE_CLIENT_EMAIL &&
      process.env.FIREBASE_PRIVATE_KEY);
  if (!hasFb)
    missing.push(
      "FIREBASE_SERVICE_ACCOUNT_BASE64 (or JSON / FILE / PROJECT_ID+CLIENT_EMAIL+PRIVATE_KEY)",
    );
  if (missing.length)
    throw new Error(`Missing environment variables: ${missing.join(", ")}`);
}
