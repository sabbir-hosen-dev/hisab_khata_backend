import path from "node:path";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import rateLimit from "express-rate-limit";
import { env } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";

import authRoutes from "./routes/auth.js";
import meRoutes from "./routes/me.js";
import accountRoutes from "./routes/accounts.js";
import transactionRoutes from "./routes/transactions.js";
import debtRoutes from "./routes/debts.js";
import kitabRoutes from "./routes/kitab.js";
import planningRoutes from "./routes/planning.js";
import groupRoutes from "./routes/groups.js";
import friendRoutes from "./routes/friends.js";
import customValueRoutes from "./routes/customValues.js";
import reportRoutes from "./routes/reports.js";
import notificationRoutes from "./routes/notifications.js";
import uploadRoutes from "./routes/uploads.js";

export function createApp() {
  const app = express();

  app.set("trust proxy", 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    }),
  );

  app.use(
    cors({
      origin: env.corsOrigins === "*" ? true : env.corsOrigins,
      credentials: true,
    }),
  );

  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 600,
      standardHeaders: true,
      legacyHeaders: false,
      message: {
        ok: false,
        message: "অনেক বেশি অনুরোধ পাঠানো হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।",
      },
    }),
  );

  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true }));
  if (env.nodeEnv !== "test") {
    app.use(morgan("dev"));
  }

  app.use("/uploads", express.static(path.resolve("uploads")));

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "hisab-khata-backend",
      database: "mongodb",
      firestore: false,
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/", (_req, res) => {
    res.json({
      ok: true,
      service: "hisab-khata-backend",
      message: "Hisab Khata API is running.",
      health: "/api/health",
      apiPrefix: "/api",
    });
  });
  app.use("/api/auth", authRoutes);
  app.use("/api/me", meRoutes);
  app.use("/api/accounts", accountRoutes);
  app.use("/api/transactions", transactionRoutes);
  app.use("/api/debts", debtRoutes);
  app.use("/api/kitab", kitabRoutes);
  app.use("/api/planning", planningRoutes);
  app.use("/api/groups", groupRoutes);
  app.use("/api/friends", friendRoutes);
  app.use("/api/custom-values", customValueRoutes);
  app.use("/api/reports", reportRoutes);
  app.use("/api/notifications", notificationRoutes);
  app.use("/api/uploads", uploadRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
