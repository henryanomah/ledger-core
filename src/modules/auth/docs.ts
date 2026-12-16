import { z } from "zod";
import type { OpenApiDocsContext } from "../docs/shared.ts";

/**
 * Registers Better Auth authentication endpoints on the OpenAPI registry.
 */
export function registerAuthDocs({ registry, userAuth, errorResponse }: OpenApiDocsContext): void {
  registry.registerPath({
    method: "post",
    path: "/api/auth/sign-up/email",
    tags: ["Authentication"],
    summary: "Register a new user and provision a USD wallet",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              email: z.string().email(),
              password: z.string().min(8),
              name: z.string().min(1)
            })
          }
        }
      }
    },
    responses: {
      200: { description: "User registered and session created" },
      400: errorResponse("Invalid registration payload"),
      422: errorResponse("Email already exists"),
      429: errorResponse("Rate limit exceeded")
    }
  });

  registry.registerPath({
    method: "post",
    path: "/api/auth/sign-in/email",
    tags: ["Authentication"],
    summary: "Sign in with email and password",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              email: z.string().email(),
              password: z.string().min(1)
            })
          }
        }
      }
    },
    responses: {
      200: { description: "Signed in; sets session cookie and returns token/user" },
      401: errorResponse("Invalid credentials"),
      429: errorResponse("Rate limit exceeded")
    }
  });

  registry.registerPath({
    method: "get",
    path: "/api/auth/get-session",
    tags: ["Authentication"],
    summary: "Get the current authenticated session",
    security: userAuth,
    responses: {
      200: { description: "Current session and user, or null if unauthenticated" },
      429: errorResponse("Rate limit exceeded")
    }
  });

  registry.registerPath({
    method: "post",
    path: "/api/auth/sign-out",
    tags: ["Authentication"],
    summary: "Sign out and revoke the current session",
    security: userAuth,
    responses: {
      200: { description: "Session revoked" },
      429: errorResponse("Rate limit exceeded")
    }
  });
}
