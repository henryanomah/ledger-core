import { toNodeHandler } from "better-auth/node";
import { sql, type SQL } from "drizzle-orm";
import express, { type Express, type Request, type Response } from "express";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import type { AppDatabase } from "./db/client.ts";
import type { AppAuth } from "./modules/auth/auth.ts";
import type { AuthMiddleware } from "./modules/auth/middleware.ts";
import type { DepositProvider } from "./modules/deposits/provider.ts";
import { createDepositRouter } from "./modules/deposits/routes.ts";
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
}

/**
 * Builds the Express application with structured logging, auth routes, wallet/deposit routes, and health checks.
 */
export function createApp({
  db,
  logger,
  auth,
  authMiddleware,
  depositProvider
}: CreateAppOptions): Express {
  const app = express();

  app.use(pinoHttp({ logger }));

  if (auth) {
    app.all("/api/auth/*splat", toNodeHandler(auth));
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

  return app;
}
