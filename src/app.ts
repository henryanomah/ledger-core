import { randomUUID } from "node:crypto";
import { toNodeHandler } from "better-auth/node";
import { sql, type SQL } from "drizzle-orm";
import cors from "cors";
import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type Response
} from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import type { AppDatabase } from "./db/client.ts";
import { createMetrics, isValidMetricsToken } from "./config/metrics.ts";
import type Stripe from "stripe";
import type { AppAuth } from "./modules/auth/auth.ts";
import type { AuthMiddleware } from "./modules/auth/middleware.ts";
import type { DepositProvider } from "./modules/deposits/provider.ts";
import { createDocsRouter } from "./modules/docs/routes.ts";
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
  metricsToken?: string;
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
  metricsToken,
  rateLimit: rateLimitOptions
}: CreateAppOptions): Express {
  const app = express();
  const metrics = createMetrics();

  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(
    cors({
      origin: corsOrigins && corsOrigins.length > 0 ? corsOrigins : false,
      credentials: true
    })
  );
  app.use((req, res, next) => {
    const incoming = req.header("x-request-id")?.trim();
    const requestId = incoming && incoming.length > 0 ? incoming : randomUUID();
    res.setHeader("X-Request-Id", requestId);
    next();
  });

  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => String(res.getHeader("X-Request-Id") || randomUUID()),
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) {
          return "error";
        }
        if (res.statusCode >= 400) {
          return "warn";
        }
        return "info";
      },
      customProps: (_req, res) => {
        const errorCode = (res as Response).locals?.errorCode as string | undefined;
        return errorCode ? { errorCode } : {};
      }
    })
  );

  app.use(metrics.middleware);

  app.get("/metrics", async (req: Request, res: Response, next) => {
    if (metricsToken && !isValidMetricsToken(req.header("authorization"), metricsToken)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    try {
      res.setHeader("Content-Type", metrics.register.contentType);
      res.status(200).send(await metrics.register.metrics());
    } catch (error) {
      next(error);
    }
  });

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

  app.get("/api/v1/health", async (req: Request, res: Response) => {
    try {
      await db.execute(sql`SELECT 1`);
      res.status(200).json({
        status: "ok",
        database: "reachable"
      });
    } catch (error) {
      res.locals.errorCode = "DATABASE_UNREACHABLE";
      req.log.error({ err: error }, "Database health check failed");
      res.status(503).json({
        status: "error",
        database: "unreachable"
      });
    }
  });

  app.get("/api/v1/ready", async (req: Request, res: Response) => {
    const uptimeSeconds = Math.floor(process.uptime());
    try {
      await db.execute(sql`SELECT 1`);
      res.status(200).json({
        status: "ready",
        uptimeSeconds,
        checks: {
          database: "reachable"
        }
      });
    } catch (error) {
      res.locals.errorCode = "DATABASE_UNREACHABLE";
      req.log.error({ err: error }, "Database readiness check failed");
      res.status(503).json({
        status: "not_ready",
        uptimeSeconds,
        checks: {
          database: "unreachable"
        }
      });
    }
  });

  app.get("/", (_req: Request, res: Response) => {
    res.redirect("/api/v1/docs");
  });

  app.use("/api/v1", createDocsRouter());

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

  const globalErrorHandler: ErrorRequestHandler = (err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    res.locals.errorCode = "INTERNAL_SERVER_ERROR";
    req.log.error({ err }, "Unhandled application error");
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(globalErrorHandler);

  return app;
}
