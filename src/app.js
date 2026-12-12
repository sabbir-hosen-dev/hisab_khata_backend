<<<<<<< HEAD
.import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { env } from './config/env.js';
import { requireAuth } from './middleware/auth.js';
import { errorHandler, ApiError } from './lib/errors.js';
import me from './routes/me.js';
import accounts from './routes/accounts.js';
import transactions from './routes/transactions.js';
import categories from './routes/categories.js';
import debts from './routes/debts.js';
import { budgets, goals, recurring } from './routes/planning.js';
import kitab from './routes/kitab.js';
import groups from './routes/groups.js';
import friends from './routes/friends.js';
import notifications from './routes/notifications.js';
import reports from './routes/reports.js';
import data from './routes/data.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin || env.corsOrigins.includes(origin.replace(/\/$/, '')))
          return cb(null, true);
        return cb(
          new ApiError(403, 'CORS', 'এই ওয়েবসাইট থেকে অনুরোধ অনুমোদিত নয়।'),
        );
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type'],
      maxAge: 600,
    }),
  );
  app.get('/api/health', (_req, res) =>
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
          code: 'RATE_LIMIT',
          message: 'অনেক বেশি অনুরোধ। কিছুক্ষণ পরে আবার চেষ্টা করুন।',
        },
      },
    });
  app.use('/api', limiter(env.rateWindowMs, env.rateMax));
  app.use('/api/groups/join', limiter(15 * 60 * 1000, 30));
  app.use(
    '/api/data/restore',
    limiter(60 * 60 * 1000, 10),
    express.json({ limit: '12mb' }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', requireAuth);
  app.use('/api/me', me);
  app.use('/api/accounts', accounts);
  app.use('/api/transactions', transactions);
  app.use('/api/categories', categories);
  app.use('/api/debts', debts);
  app.use('/api/budgets', budgets);
  app.use('/api/goals', goals);
  app.use('/api/recurring', recurring);
  app.use('/api/kitab', kitab);
  app.use('/api/groups', groups);
  app.use('/api/friends', friends);
  app.use('/api/notifications', notifications);
  app.use('/api/reports', reports);
  app.use('/api/data', data);
  app.use('/api', (_req, _res, next) =>
    next(new ApiError(404, 'NOT_FOUND', 'API পাওয়া যায়নি।')),
  );
  app.use(errorHandler);
=======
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

>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
  return app;
}
