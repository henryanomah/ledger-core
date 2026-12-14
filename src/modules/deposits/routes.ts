import { Router, type ErrorRequestHandler, type RequestHandler, type Response } from "express";
import { ZodError, z } from "zod";
import type { AppDatabase } from "../../db/client.ts";
import type { AuthenticatedUser } from "../auth/middleware.ts";
import { createIdempotentHandler } from "../idempotency/middleware.ts";
import type { DepositProvider } from "./provider.ts";
import {
  DepositAlreadyFinalizedError,
  DepositForbiddenError,
  DepositNotFoundError,
  WalletInactiveError,
  createDeposit,
  failDeposit,
  getDepositForUser,
  settleDeposit
} from "./service.ts";
import { parseCreateDepositInput } from "./validation.ts";

const uuidParamSchema = z.string().uuid();
const failBodySchema = z.object({
  reason: z.string().trim().min(1).default("Simulated payment failure")
});

export interface CreateDepositRouterOptions {
  db: AppDatabase;
  requireAuth: RequestHandler;
  provider: DepositProvider;
}

function handleDepositError(error: unknown, res: Response): boolean {
  if (error instanceof ZodError) {
    res.status(400).json({ error: error.issues[0]?.message ?? "Invalid request payload" });
    return true;
  }
  if (error instanceof DepositNotFoundError) {
    res.status(404).json({ error: error.message });
    return true;
  }
  if (error instanceof DepositForbiddenError) {
    res.status(403).json({ error: error.message });
    return true;
  }
  if (error instanceof DepositAlreadyFinalizedError || error instanceof WalletInactiveError) {
    res.status(409).json({ error: error.message });
    return true;
  }
  return false;
}

/**
 * Mounts deposit initiation, lookup, and simulated settlement/failure routes.
 */
export function createDepositRouter({
  db,
  requireAuth,
  provider
}: CreateDepositRouterOptions): Router {
  const router = Router();

  const validateDepositBody: RequestHandler = (req, res, next) => {
    try {
      res.locals.validatedBody = parseCreateDepositInput(req.body);
      next();
    } catch (error) {
      if (!handleDepositError(error, res)) {
        next(error);
      }
    }
  };

  const handleCreateDeposit = createIdempotentHandler(
    { db, endpoint: "POST /api/v1/deposits" },
    async ({ req, user, tx }) => {
      const input = (req.res?.locals.validatedBody ??
        parseCreateDepositInput(req.body)) as ReturnType<typeof parseCreateDepositInput>;
      const deposit = await createDeposit({
        tx,
        userId: user.id,
        amountCents: input.amountCents,
        currency: input.currency,
        provider
      });
      return { status: 201, body: deposit };
    }
  );

  router.post("/", requireAuth, validateDepositBody, handleCreateDeposit);

  router.get("/:id", requireAuth, async (req, res, next) => {
    try {
      const depositId = uuidParamSchema.parse(req.params.id);
      const user = res.locals.user as AuthenticatedUser;
      const deposit = await getDepositForUser({ db, depositId, userId: user.id });
      res.status(200).json(deposit);
    } catch (error) {
      if (!handleDepositError(error, res)) {
        next(error);
      }
    }
  });

  if (provider.name === "simulated") {
    router.post("/:id/simulate-settle", requireAuth, async (req, res, next) => {
      try {
        const depositId = uuidParamSchema.parse(req.params.id);
        const user = res.locals.user as AuthenticatedUser;
        const deposit = await settleDeposit({ db, depositId, userId: user.id });
        res.status(200).json(deposit);
      } catch (error) {
        if (!handleDepositError(error, res)) {
          next(error);
        }
      }
    });

    router.post("/:id/simulate-fail", requireAuth, async (req, res, next) => {
      try {
        const depositId = uuidParamSchema.parse(req.params.id);
        const { reason } = failBodySchema.parse(req.body ?? {});
        const user = res.locals.user as AuthenticatedUser;
        const deposit = await failDeposit({ db, depositId, reason, userId: user.id });
        res.status(200).json(deposit);
      } catch (error) {
        if (!handleDepositError(error, res)) {
          next(error);
        }
      }
    });
  }

  const depositErrorMiddleware: ErrorRequestHandler = (error, _req, res, next) => {
    if (!handleDepositError(error, res)) {
      next(error);
    }
  };
  router.use(depositErrorMiddleware);

  return router;
}
