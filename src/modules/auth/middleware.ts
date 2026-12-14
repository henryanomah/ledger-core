import { fromNodeHeaders } from "better-auth/node";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AppAuth } from "./auth.ts";

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role?: string | null | undefined;
}

export interface AuthMiddleware {
  requireAuth: RequestHandler;
  requireAdmin: RequestHandler;
}

/**
 * Builds Express middleware for stateful Better Auth session and admin RBAC enforcement.
 */
export function createAuthMiddleware(auth: AppAuth): AuthMiddleware {
  const authenticate = async (req: Request, res: Response): Promise<AuthenticatedUser | null> => {
    const existing = res.locals.user as AuthenticatedUser | undefined;
    if (existing) {
      return existing;
    }

    const result = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers)
    });
    const user = result?.user ?? null;

    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return null;
    }

    res.locals.user = user;
    return user;
  };

  const requireAuth: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await authenticate(req, res);
      if (user) {
        next();
      }
    } catch (error) {
      next(error);
    }
  };

  const requireAdmin: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await authenticate(req, res);
      if (!user) {
        return;
      }

      if (user.role !== "admin") {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      next();
    } catch (error) {
      next(error);
    }
  };

  return { requireAuth, requireAdmin };
}
