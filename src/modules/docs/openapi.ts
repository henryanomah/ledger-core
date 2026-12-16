import { OpenApiGeneratorV31 } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import { registerAuthDocs } from "../auth/docs.ts";
import { registerDepositDocs } from "../deposits/docs.ts";
import { registerLedgerDocs } from "../ledger/docs.ts";
import { registerTransferDocs } from "../transfers/docs.ts";
import { registerWalletDocs } from "../wallets/docs.ts";
import { registerWithdrawalDocs } from "../withdrawals/docs.ts";
import { createOpenApiDocsContext } from "./shared.ts";

/**
 * Builds the OpenAPI 3.1 specification document by composing shared components
 * and per-module route registrations.
 */
export function buildOpenApiSpec() {
  const ctx = createOpenApiDocsContext();
  const { registry } = ctx;

  registry.registerPath({
    method: "get",
    path: "/api/v1/health",
    tags: ["System"],
    summary: "Liveness & database health check",
    responses: {
      200: {
        description: "Application and database are healthy",
        content: {
          "application/json": {
            schema: z.object({ status: z.literal("ok"), database: z.literal("reachable") })
          }
        }
      },
      503: {
        description: "Database is unreachable",
        content: {
          "application/json": {
            schema: z.object({ status: z.literal("error"), database: z.literal("unreachable") })
          }
        }
      }
    }
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/ready",
    tags: ["System"],
    summary: "Readiness probe with uptime",
    responses: {
      200: {
        description: "Service is ready to accept traffic",
        content: {
          "application/json": {
            schema: z.object({
              status: z.literal("ready"),
              uptimeSeconds: z.number().int().nonnegative(),
              checks: z.object({ database: z.literal("reachable") })
            })
          }
        }
      },
      503: {
        description: "Service is not ready",
        content: {
          "application/json": {
            schema: z.object({
              status: z.literal("not_ready"),
              uptimeSeconds: z.number().int().nonnegative(),
              checks: z.object({ database: z.literal("unreachable") })
            })
          }
        }
      }
    }
  });

  registerAuthDocs(ctx);
  registerWalletDocs(ctx);
  registerDepositDocs(ctx);
  registerTransferDocs(ctx);
  registerWithdrawalDocs(ctx);
  registerLedgerDocs(ctx);

  const generator = new OpenApiGeneratorV31(registry.definitions);

  return generator.generateDocument({
    openapi: "3.1.0",
    info: {
      title: "LedgerCore API",
      version: "0.1.0",
      description: [
        "Digital wallet and double-entry financial ledger backend API.",
        "",
        "### Monetary Units",
        "All monetary amounts (`amountCents`, `availableBalance`, `totalDebits`, `totalCredits`) are represented as **positive or non-negative integers in minor units (cents)**. For example, `$100.00` is `10000`.",
        "",
        "### Authentication & Admin RBAC",
        "- **Cookie or Bearer**: Authenticate via [`POST /api/auth/sign-up/email`](#tag/authentication/POST/api/auth/sign-up/email) or [`POST /api/auth/sign-in/email`](#tag/authentication/POST/api/auth/sign-in/email). Better Auth sets an HTTP-only `better-auth.session_token` cookie (used automatically in the browser) and also accepts `Authorization: Bearer <token>`.",
        "- **Roles**: Public sign-up always provisions a standard `user` account. `/api/v1/admin/*` endpoints require `role: admin` and return `403 Forbidden` for standard users.",
        "",
        "### Idempotency (`Idempotency-Key`)",
        "Mutating financial endpoints (`POST /api/v1/deposits`, `POST /api/v1/transfers`, `POST /api/v1/withdrawals`) require an `Idempotency-Key` header:",
        "- **Same key + same payload**: Safely replays the original `201` response without duplicating ledger entries.",
        "- **Same key + different payload**: Rejected with `422 Unprocessable Entity`.",
        "- **Concurrent in-flight request with same key**: Rejected with `409 Conflict`.",
        "",
        "### Cursor Pagination",
        "[`GET /api/v1/wallet/transactions`](#tag/wallets/GET/api/v1/wallet/transactions) uses keyset pagination (`limit` 1–100, default 20, and opaque base64url `cursor`). Pass `nextCursor` from the previous response as `cursor` to fetch the next page (`null` when exhausted).",
        "",
        "### Error Contracts",
        "All errors return JSON `{ \"error\": \"<message>\" }`:",
        "- **`400` Bad Request**: Invalid request body, query parameter, UUID format, or missing `Idempotency-Key`",
        "- **`401` Unauthorized**: Missing, expired, or invalid authentication session/token",
        "- **`403` Forbidden**: Authenticated user lacks ownership of the resource or `admin` role",
        "- **`404` Not Found**: Wallet, deposit, withdrawal, or transaction not found",
        "- **`409` Conflict**: State conflict (inactive wallet, already finalized, already reversed, or in-flight idempotency key)",
        "- **`422` Unprocessable Entity**: Business rule violation (insufficient balance or `Idempotency-Key` payload mismatch)",
        "- **`429` Too Many Requests**: Rate limit exceeded",
        "",
        "### Quickstart Walkthrough",
        "1. **Register users**: Call [`POST /api/auth/sign-up/email`](#tag/authentication/POST/api/auth/sign-up/email) for User A and User B (auto-provisions a USD wallet for each).",
        "2. **Sign in & inspect wallet**: Call [`POST /api/auth/sign-in/email`](#tag/authentication/POST/api/auth/sign-in/email), then [`GET /api/v1/wallet`](#tag/wallets/GET/api/v1/wallet) to copy `walletId` and check `availableBalance`.",
        "3. **Fund wallet**: Call [`POST /api/v1/deposits`](#tag/deposits/POST/api/v1/deposits) with an `Idempotency-Key` header (settled asynchronously via [`POST /api/v1/webhooks/stripe`](#tag/deposits/POST/api/v1/webhooks/stripe)).",
        "4. **Transfer or withdraw**: Call [`POST /api/v1/transfers`](#tag/transfers/POST/api/v1/transfers) using User B's `walletId` as `toWalletId`, or [`POST /api/v1/withdrawals`](#tag/withdrawals/POST/api/v1/withdrawals)."
      ].join("\n")
    },
    tags: [
      {
        name: "System",
        description: "Liveness and database readiness probes for health monitoring and load balancers."
      },
      {
        name: "Authentication",
        description:
          "Better Auth email/password registration, sign-in, session inspection, and sign-out. Supports both HTTP-only session cookies and Bearer tokens."
      },
      {
        name: "Wallets",
        description:
          "Authenticated user wallet balance and cursor-paginated double-entry ledger transaction history."
      },
      {
        name: "Deposits",
        description:
          "Idempotent deposit initiation, status lookup, and HMAC-verified Stripe webhook settlement."
      },
      {
        name: "Transfers",
        description:
          "Atomic peer-to-peer wallet transfers backed by deadlock-safe ascending account locking and idempotency keys."
      },
      {
        name: "Withdrawals",
        description:
          "Idempotent withdrawal initiation with immediate ledger holds and status lookup."
      },
      {
        name: "Admin",
        description:
          "Role-protected administrative operations (`role: admin`) for withdrawal settlement/failure, journal reversals, and global trial-balance reconciliation."
      }
    ],
    servers: [{ url: "/" }]
  });
}
