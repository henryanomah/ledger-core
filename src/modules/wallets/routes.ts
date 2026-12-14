import { Router, type RequestHandler } from "express";
import type { AppDatabase } from "../../db/client.ts";
import type { AuthenticatedUser } from "../auth/middleware.ts";
import { getWalletByUserId } from "./service.ts";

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

  return router;
}
