import admin from "firebase-admin";
import fs from "node:fs";
let app;
// Priority: BASE64 -> JSON -> key FILE (e.g. Render Secret File /etc/secrets/serviceAccount.json) -> separate fields
function credential() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64)
    return JSON.parse(
      Buffer.from(
        process.env.FIREBASE_SERVICE_ACCOUNT_BASE64.trim(),
        "base64",
      ).toString("utf8"),
    );
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const file =
    process.env.FIREBASE_SERVICE_ACCOUNT_FILE ||
    "/etc/secrets/serviceAccount.json";
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  return {
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
  };
}
export function firebaseAdmin() {
  if (!app)
    app = admin.initializeApp({
      credential: admin.credential.cert(credential()),
    });
  return admin;
}
export const firebaseAuth = () => firebaseAdmin().auth(app);
