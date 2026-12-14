import { Router, type ErrorRequestHandler, type RequestHandler, type Response } from "express";
import { ZodError, z } from "zod";
import type { AppDatabase } from "../../db/client.ts";
import type { AuthenticatedUser } from "../auth/middleware.ts";
import { createIdempotentHandler } from "../idempotency/middleware.ts";
import { InsufficientBalanceError } from "../ledger/service.ts";
import { WalletInactiveError } from "../wallets/service.ts";
import {
  WithdrawalAlreadyFinalizedError,
  WithdrawalForbiddenError,
  WithdrawalNotFoundError,
  createWithdrawal,
  failWithdrawal,
  getWithdrawalForUser,
  settleWithdrawal
} from "./service.ts";
import { parseCreateWithdrawalInput } from "./validation.ts";

const uuidParamSchema = z.string().uuid();
const failBodySchema = z.object({
  reason: z.string().trim().min(1).default("Simulated payout failure")
});

function handleWithdrawalError(error: unknown, res: Response): boolean {
  if (error instanceof ZodError) {
    res.status(400).json({ error: error.issues[0]?.message ?? "Invalid request payload" });
    return true;
  }
  if (error instanceof WithdrawalNotFoundError) {
    res.status(404).json({ error: error.message });
    return true;
  }
  if (error instanceof WithdrawalForbiddenError) {
    res.status(403).json({ error: error.message });
    return true;
  }
  if (error instanceof InsufficientBalanceError) {
    res.status(422).json({ error: error.message });
    return true;
  }
  if (error instanceof WithdrawalAlreadyFinalizedError || error instanceof WalletInactiveError) {
    res.status(409).json({ error: error.message });
    return true;
  }
  return false;
}

const withdrawalErrorMiddleware: ErrorRequestHandler = (error, _req, res, next) => {
  if (!handleWithdrawalError(error, res)) {
    next(error);
  }
};

/**
 * Mounts user-facing withdrawal initiation and lookup endpoints.
 */
export function createWithdrawalRouter({
  db,
  requireAuth
}: {
  db: AppDatabase;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();

  const validateWithdrawalBody: RequestHandler = (req, res, next) => {
    try {
      res.locals.validatedBody = parseCreateWithdrawalInput(req.body);
      next();
    } catch (error) {
      if (!handleWithdrawalError(error, res)) {
        next(error);
      }
    }
  };

  const handleCreateWithdrawal = createIdempotentHandler(
    { db, endpoint: "POST /api/v1/withdrawals" },
    async ({ req, user, tx }) => {
      const input = (req.res?.locals.validatedBody ??
        parseCreateWithdrawalInput(req.body)) as ReturnType<typeof parseCreateWithdrawalInput>;

      const withdrawal = await createWithdrawal({
        tx,
        userId: user.id,
        amountCents: input.amountCents,
        currency: input.currency
      });
      return { status: 201, body: withdrawal };
    }
  );

  router.post("/", requireAuth, validateWithdrawalBody, handleCreateWithdrawal);

  router.get("/:id", requireAuth, async (req, res, next) => {
    try {
      const withdrawalId = uuidParamSchema.parse(req.params.id);
      const user = res.locals.user as AuthenticatedUser;
      const withdrawal = await getWithdrawalForUser({ db, withdrawalId, userId: user.id });
      res.status(200).json(withdrawal);
    } catch (error) {
      next(error);
    }
  });

  router.use(withdrawalErrorMiddleware);
  return router;
}

/**
 * Mounts admin-only withdrawal settlement and failure endpoints.
 */
export function createAdminWithdrawalRouter({
  db,
  requireAdmin
}: {
  db: AppDatabase;
  requireAdmin: RequestHandler;
}): Router {
  const router = Router();

  router.post("/:id/settle", requireAdmin, async (req, res, next) => {
    try {
      const withdrawalId = uuidParamSchema.parse(req.params.id);
      const withdrawal = await settleWithdrawal({ db, withdrawalId });
      res.status(200).json(withdrawal);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/fail", requireAdmin, async (req, res, next) => {
    try {
      const withdrawalId = uuidParamSchema.parse(req.params.id);
      const { reason } = failBodySchema.parse(req.body ?? {});
      const withdrawal = await failWithdrawal({ db, withdrawalId, reason });
      res.status(200).json(withdrawal);
    } catch (error) {
      next(error);
    }
  });

  router.use(withdrawalErrorMiddleware);
  return router;
}
