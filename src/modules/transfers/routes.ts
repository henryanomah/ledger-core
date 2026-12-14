import { Router, type ErrorRequestHandler, type RequestHandler } from "express";
import { ZodError } from "zod";
import type { AppDatabase } from "../../db/client.ts";
import { createIdempotentHandler } from "../idempotency/middleware.ts";
import { InsufficientBalanceError } from "../ledger/service.ts";
import { WalletInactiveError } from "../wallets/service.ts";
import {
  RecipientWalletNotFoundError,
  SelfTransferError,
  executeTransfer
} from "./service.ts";
import { parseCreateTransferInput } from "./validation.ts";

export interface CreateTransferRouterOptions {
  db: AppDatabase;
  requireAuth: RequestHandler;
}

/**
 * Mounts authenticated peer-to-peer transfer endpoints.
 */
export function createTransferRouter({ db, requireAuth }: CreateTransferRouterOptions): Router {
  const router = Router();

  const validateTransferBody: RequestHandler = (req, res, next) => {
    try {
      res.locals.validatedBody = parseCreateTransferInput(req.body);
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        res.status(400).json({ error: error.issues[0]?.message ?? "Invalid request payload" });
        return;
      }
      next(error);
    }
  };

  const handleCreateTransfer = createIdempotentHandler(
    { db, endpoint: "POST /api/v1/transfers" },
    async ({ req, user, tx }) => {
      const input = (req.res?.locals.validatedBody ??
        parseCreateTransferInput(req.body)) as ReturnType<typeof parseCreateTransferInput>;

      const transfer = await executeTransfer({
        tx,
        senderUserId: user.id,
        toWalletId: input.toWalletId,
        amountCents: input.amountCents,
        currency: input.currency
      });

      return { status: 201, body: transfer };
    }
  );

  router.post("/", requireAuth, validateTransferBody, handleCreateTransfer);

  const transferErrorMiddleware: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof SelfTransferError) {
      res.status(400).json({ error: error.message });
      return;
    }
    if (error instanceof RecipientWalletNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof InsufficientBalanceError) {
      res.status(422).json({ error: error.message });
      return;
    }
    if (error instanceof WalletInactiveError) {
      res.status(409).json({ error: error.message });
      return;
    }
    next(error);
  };
  router.use(transferErrorMiddleware);

  return router;
}
