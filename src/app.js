import express from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import { env } from "./config/env.js";
import { requireAuth } from "./middleware/auth.js";
import { errorHandler, ApiError } from "./lib/errors.js";
import me from "./routes/me.js";
import accounts from "./routes/accounts.js";
import transactions from "./routes/transactions.js";
import categories from "./routes/categories.js";
import debts from "./routes/debts.js";
import { budgets, goals, recurring } from "./routes/planning.js";
import kitab from "./routes/kitab.js";
import groups from "./routes/groups.js";
import friends from "./routes/friends.js";
import notifications from "./routes/notifications.js";
import reports from "./routes/reports.js";
import data from "./routes/data.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin || env.corsOrigins.includes(origin.replace(/\/$/, "")))
          return cb(null, true);
        return cb(
          new ApiError(403, "CORS", "এই ওয়েবসাইট থেকে অনুরোধ অনুমোদিত নয়।"),
        );
      },
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Authorization", "Content-Type"],
      maxAge: 600,
    }),
  );
  app.get("/api/health", (_req, res) =>
    res.json({ ok: true, time: new Date().toISOString() }),
  );
  const limiter = (windowMs, max) =>
    rateLimit({
      windowMs,
      max,
      standardHeaders: true,
      legacyHeaders: false,
      message: {
        error: {
          code: "RATE_LIMIT",
          message: "অনেক বেশি অনুরোধ। কিছুক্ষণ পরে আবার চেষ্টা করুন।",
        },
      },
    });
  app.use("/api", limiter(env.rateWindowMs, env.rateMax));
  app.use("/api/groups/join", limiter(15 * 60 * 1000, 30));
  app.use(
    "/api/data/restore",
    limiter(60 * 60 * 1000, 10),
    express.json({ limit: "12mb" }),
  );
  app.use(express.json({ limit: "1mb" }));
  app.use("/api", requireAuth);
  app.use("/api/me", me);
  app.use("/api/accounts", accounts);
  app.use("/api/transactions", transactions);
  app.use("/api/categories", categories);
  app.use("/api/debts", debts);
  app.use("/api/budgets", budgets);
  app.use("/api/goals", goals);
  app.use("/api/recurring", recurring);
  app.use("/api/kitab", kitab);
  app.use("/api/groups", groups);
  app.use("/api/friends", friends);
  app.use("/api/notifications", notifications);
  app.use("/api/reports", reports);
  app.use("/api/data", data);
  app.use("/api", (_req, _res, next) =>
    next(new ApiError(404, "NOT_FOUND", "API পাওয়া যায়নি।")),
  );
  app.get("/", (req, res) => {
    res.status(200).json({
      success: true,
      message: "Hisab Khata Backend is running",
      status: "Live",
    });
  });
  app.use(errorHandler);
  return app;
}
