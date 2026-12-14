import { Router, type RequestHandler } from "express";
import { ZodError } from "zod";
import type { AppDatabase } from "../../db/client.ts";
import type { AuthenticatedUser } from "../auth/middleware.ts";
import { parseWalletTransactionsQuery } from "./pagination.ts";
import { getWalletByUserId, getWalletTransactions } from "./service.ts";

export interface CreateWalletRouterOptions {
  db: AppDatabase;
  requireAuth: RequestHandler;
}

/**
 * Mounts authenticated wallet endpoints.
 */
export function createWalletRouter({ db, requireAuth }: CreateWalletRouterOptions): Router {
  const router = Router();

  router.get("/", requireAuth, async (_req, res, next) => {
    try {
      const user = res.locals.user as AuthenticatedUser;
      const wallet = await getWalletByUserId(db, user.id);

      if (!wallet) {
        res.status(404).json({ error: "Wallet not found" });
        return;
      }

      res.status(200).json(wallet);
    } catch (error) {
      next(error);
    }
  });

  router.get("/transactions", requireAuth, async (req, res, next) => {
    try {
      let query: ReturnType<typeof parseWalletTransactionsQuery>;
      try {
        query = parseWalletTransactionsQuery(req.query);
      } catch (error) {
        if (error instanceof ZodError || error instanceof SyntaxError) {
          res.status(400).json({ error: "Invalid pagination query parameters" });
          return;
        }
        throw error;
      }

      const user = res.locals.user as AuthenticatedUser;
      const page = await getWalletTransactions({
        db,
        userId: user.id,
        limit: query.limit,
        cursor: query.cursor
      });

      if (!page) {
        res.status(404).json({ error: "Wallet not found" });
        return;
      }

      res.status(200).json(page);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
