import { Router, type ErrorRequestHandler, type RequestHandler } from "express";
import { ZodError, z } from "zod";
import type { AppDatabase } from "../../db/client.ts";
import {
  InsufficientBalanceError,
  LedgerService,
  TransactionAlreadyReversedError,
  TransactionNotFoundError
} from "./service.ts";

const uuidParamSchema = z.string().uuid();
const reverseBodySchema = z.object({
  reason: z.string().trim().min(1).optional()
});

/**
 * Mounts admin-only ledger transaction endpoints.
 */
export function createAdminLedgerRouter({
  db,
  requireAdmin
}: {
  db: AppDatabase;
  requireAdmin: RequestHandler;
}): Router {
  const router = Router();

  router.post("/:id/reverse", requireAdmin, async (req, res, next) => {
    try {
      const transactionId = uuidParamSchema.parse(req.params.id);
      const body = reverseBodySchema.parse(req.body ?? {});

      const posted = await LedgerService.reverseTransaction({
        db,
        transactionId,
        ...(body.reason ? { reason: body.reason } : {})
      });

      res.status(201).json({
        transactionId: posted.transaction.id,
        referenceId: posted.transaction.referenceId,
        reversesTransactionId: posted.transaction.reversesTransactionId,
        description: posted.transaction.description
      });
    } catch (error) {
      next(error);
    }
  });

  const ledgerErrorMiddleware: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ error: error.issues[0]?.message ?? "Invalid request" });
      return;
    }
    if (error instanceof TransactionNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof TransactionAlreadyReversedError) {
      res.status(409).json({ error: error.message });
      return;
    }
    if (error instanceof InsufficientBalanceError) {
      res.status(422).json({ error: error.message });
      return;
    }
    next(error);
  };

  router.use(ledgerErrorMiddleware);
  return router;
}

/**
 * Mounts admin-only global trial-balance and reconciliation endpoint.
 */
export function createAdminReconciliationRouter({
  db,
  requireAdmin
}: {
  db: AppDatabase;
  requireAdmin: RequestHandler;
}): Router {
  const router = Router();

  router.get("/", requireAdmin, async (_req, res, next) => {
    try {
      const report = await LedgerService.reconcileLedger(db);
      res.status(200).json(report);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
