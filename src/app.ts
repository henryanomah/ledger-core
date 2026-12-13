import { sql, type SQL } from "drizzle-orm";
import express, { type Express, type Request, type Response } from "express";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";

export interface HealthCheckDb {
  execute: (query: SQL) => Promise<unknown>;
}

export interface CreateAppOptions {
  db: HealthCheckDb;
  logger: Logger;
}

/**
 * Builds the Express application with structured request logging and health checks.
 */
export function createApp({ db, logger }: CreateAppOptions): Express {
  const app = express();

  app.use(express.json());
  app.use(pinoHttp({ logger }));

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

  return app;
}
