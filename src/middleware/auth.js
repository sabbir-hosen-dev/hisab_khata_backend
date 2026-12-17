import { firebaseAuth } from "../config/firebase.js";
import { env } from "../config/env.js";
import { ApiError } from "../lib/errors.js";
import { classifyAuthError } from "../lib/authErrors.js";

// Identity comes ONLY from a verified Firebase ID token. A userId sent by the client is never trusted.
export async function requireAuth(req, _res, next) {
  try {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
    if (!m) throw new ApiError(401, "UNAUTHENTICATED", "লগইন প্রয়োজন।");
    let d;
    try {
      d = await firebaseAuth().verifyIdToken(m[1], env.checkRevoked);
    } catch (e) {
      const c = classifyAuthError(e);
      if (c.status >= 500)
        console.error(
          "[auth] token verification unavailable:",
          e?.code || e?.name,
          e?.message,
        );
      // Local/dev only: show the real Firebase Admin reason on screen (never in production).
      const why =
        c.status >= 500 && !env.isProd
          ? ` [${e?.code || e?.name || "unknown"}: ${String(e?.message || "")
              .split("\n")[0]
              .slice(0, 160)}]`
          : "";
      throw new ApiError(c.status, c.code, c.message + why);
    }
    req.user = {
      uid: d.uid,
      email: (d.email || "").toLowerCase(),
      name: d.name || "",
      picture: d.picture || "",
      emailVerified: !!d.email_verified,
      authTime: d.auth_time,
      provider: d.firebase?.sign_in_provider || "",
    };
    next();
  } catch (e) {
    next(e);
  }
}
