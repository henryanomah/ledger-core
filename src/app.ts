import { toNodeHandler } from "better-auth/node";
import { sql, type SQL } from "drizzle-orm";
import cors from "cors";
import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type Response
} from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import type { AppDatabase } from "./db/client.ts";
import type Stripe from "stripe";
import type { AppAuth } from "./modules/auth/auth.ts";
import type { AuthMiddleware } from "./modules/auth/middleware.ts";
import type { DepositProvider } from "./modules/deposits/provider.ts";
import { createDepositRouter } from "./modules/deposits/routes.ts";
import { createStripeWebhookRouter } from "./modules/deposits/webhook.ts";
import {
  createAdminLedgerRouter,
  createAdminReconciliationRouter
} from "./modules/ledger/routes.ts";
import { createTransferRouter } from "./modules/transfers/routes.ts";
import { createWalletRouter } from "./modules/wallets/routes.ts";
import {
  createAdminWithdrawalRouter,
  createWithdrawalRouter
} from "./modules/withdrawals/routes.ts";

export interface HealthCheckDb {
  execute: (query: SQL) => Promise<unknown>;
}

export interface CreateAppOptions {
  db: HealthCheckDb;
  logger: Logger;
  auth?: AppAuth;
  authMiddleware?: AuthMiddleware;
  depositProvider?: DepositProvider;
  stripeWebhook?: {
    stripe: Stripe;
    webhookSecret: string;
  };
  corsOrigins?: string[];
  rateLimit?: {
    authMax?: number;
    apiMax?: number;
    windowMs?: number;
  };
}

/**
 * Builds the Express application with security headers, rate limiting, structured logging, auth routes, wallet/deposit routes, and health checks.
 */
export function createApp({
  db,
  logger,
  auth,
  authMiddleware,
  depositProvider,
  stripeWebhook,
  corsOrigins,
  rateLimit: rateLimitOptions
}: CreateAppOptions): Express {
  const app = express();

  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(
    cors({
      origin: corsOrigins && corsOrigins.length > 0 ? corsOrigins : false,
      credentials: true
    })
  );
  app.use(pinoHttp({ logger }));

  const windowMs = rateLimitOptions?.windowMs ?? 15 * 60 * 1000;
  const authLimiter = rateLimit({
    windowMs,
    limit: rateLimitOptions?.authMax ?? 60,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many authentication requests, please try again later" }
  });
  const apiLimiter = rateLimit({
    windowMs,
    limit: rateLimitOptions?.apiMax ?? 300,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests, please try again later" }
  });

  if (auth) {
    app.use("/api/auth", authLimiter);
    app.all("/api/auth/*splat", toNodeHandler(auth));
  }

  if (stripeWebhook) {
    app.use(
      "/api/v1/webhooks/stripe",
      createStripeWebhookRouter({
        db: db as AppDatabase,
        stripe: stripeWebhook.stripe,
        webhookSecret: stripeWebhook.webhookSecret
      })
    );
  }

  app.use(express.json());

  app.get("/api/v1/health", async (_req: Request, res: Response) => {
    try {
      await db.execute(sql`SELECT 1`);
      res.status(200).json({
        status: "ok",
        database: "reachable"
      });
    } catch (error) {
      logger.error({ err: error }, "Database health check failed");
      res.status(503).json({
        status: "error",
        database: "unreachable"
      });
    }
  });

  if (authMiddleware) {
    app.use("/api/v1", apiLimiter);

    app.use(
      "/api/v1/wallet",
      createWalletRouter({
        db: db as AppDatabase,
        requireAuth: authMiddleware.requireAuth
      })
    );

    app.use(
      "/api/v1/transfers",
      createTransferRouter({
        db: db as AppDatabase,
        requireAuth: authMiddleware.requireAuth
      })
    );

    app.use(
      "/api/v1/withdrawals",
      createWithdrawalRouter({
        db: db as AppDatabase,
        requireAuth: authMiddleware.requireAuth
      })
    );

    app.use(
      "/api/v1/admin/withdrawals",
      createAdminWithdrawalRouter({
        db: db as AppDatabase,
        requireAdmin: authMiddleware.requireAdmin
      })
    );

    app.use(
      "/api/v1/admin/transactions",
      createAdminLedgerRouter({
        db: db as AppDatabase,
        requireAdmin: authMiddleware.requireAdmin
      })
    );

    app.use(
      "/api/v1/admin/reconciliation",
      createAdminReconciliationRouter({
        db: db as AppDatabase,
        requireAdmin: authMiddleware.requireAdmin
      })
    );

    if (depositProvider) {
      app.use(
        "/api/v1/deposits",
        createDepositRouter({
          db: db as AppDatabase,
          requireAuth: authMiddleware.requireAuth,
          provider: depositProvider
        })
      );
    }
  }

  const globalErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    logger.error({ err }, "Unhandled application error");
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(globalErrorHandler);

  return app;
}
