import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AppDatabase } from "../../db/client.ts";
import type { AuthenticatedUser } from "../auth/middleware.ts";
import {
  DEFAULT_STALE_AFTER_MS,
  executeIdempotent,
  type AppTransaction,
  type IdempotentResult
} from "./service.ts";

export interface IdempotentMiddlewareOptions {
  db: AppDatabase;
  endpoint: string;
  staleAfterMs?: number;
}

export type IdempotentRouteHandler<T = unknown> = (ctx: {
  req: Request;
  user: AuthenticatedUser;
  tx: AppTransaction;
}) => Promise<IdempotentResult<T>>;

/**
 * Wraps an authenticated mutating route with Idempotency-Key validation, atomic execution,
 * response replay, payload-mismatch rejection (422), and in-flight conflict protection (409).
 */
export function createIdempotentHandler<T>(
  { db, endpoint, staleAfterMs = DEFAULT_STALE_AFTER_MS }: IdempotentMiddlewareOptions,
  handler: IdempotentRouteHandler<T>
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = req.header("idempotency-key")?.trim();
      if (!key) {
        res.status(400).json({ error: "Idempotency-Key header is required" });
        return;
      }

      const user = res.locals.user as AuthenticatedUser | undefined;
      if (!user) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const outcome = await executeIdempotent({
        db,
        userId: user.id,
        endpoint,
        key,
        payload: req.body,
        staleAfterMs,
        handler: (tx) => handler({ req, user, tx })
      });

      if (outcome.kind === "mismatch") {
        res.status(422).json({
          error: "Idempotency-Key already used with a different request payload"
        });
        return;
      }

      if (outcome.kind === "in_flight") {
        res.status(409).json({
          error: "A request with this Idempotency-Key is currently in progress"
        });
        return;
      }

      res.status(outcome.status).json(outcome.body);
    } catch (error) {
      next(error);
    }
  };
}
