import { z } from "zod";
import type { OpenApiDocsContext } from "../docs/shared.ts";
import { createWithdrawalSchema } from "./validation.ts";

/**
 * Registers user and admin withdrawal endpoints on the OpenAPI registry.
 */
export function registerWithdrawalDocs({
  registry,
  userAuth,
  uuidParam,
  IdempotencyHeaderSchema,
  errorResponse
}: OpenApiDocsContext): void {
  const WithdrawalDtoSchema = registry.register(
    "Withdrawal",
    z.object({
      withdrawalId: z.string().uuid(),
      walletId: z.string().uuid(),
      amountCents: z.number().int().positive().openapi({ example: 1500 }),
      currency: z.string().openapi({ example: "USD" }),
      status: z.enum(["pending", "settled", "failed"]),
      holdTransactionId: z.string().uuid(),
      settlementTransactionId: z.string().uuid().nullable(),
      failureReason: z.string().nullable()
    })
  );

  const FailureReasonBodySchema = z.object({
    reason: z.string().trim().min(1).default("Simulated payout failure").optional()
  });

  const withdrawalIdParam = uuidParam(
    "Withdrawal UUID (`withdrawalId`) returned by `POST /api/v1/withdrawals`."
  );

  registry.registerPath({
    method: "post",
    path: "/api/v1/withdrawals",
    tags: ["Withdrawals"],
    summary: "Initiate a withdrawal and place an atomic ledger hold",
    description:
      "Requires an authenticated user with sufficient `availableBalance` and an `Idempotency-Key` header. Places an immediate ledger hold and returns `withdrawalId` until settled or failed by an admin.",
    security: userAuth,
    request: {
      headers: IdempotencyHeaderSchema,
      body: { content: { "application/json": { schema: createWithdrawalSchema } } }
    },
    responses: {
      201: {
        description: "Withdrawal initiated with funds held",
        content: { "application/json": { schema: WithdrawalDtoSchema } }
      },
      400: errorResponse("Invalid payload or missing Idempotency-Key", "Idempotency-Key header is required"),
      401: errorResponse("Unauthorized", "Unauthorized"),
      409: errorResponse(
        "Wallet inactive or request with Idempotency-Key in flight",
        "A request with this Idempotency-Key is currently in progress"
      ),
      422: errorResponse("Insufficient balance or Idempotency-Key payload mismatch", "Insufficient balance"),
      429: errorResponse("Rate limit exceeded", "Too many requests, please try again later")
    }
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/withdrawals/{id}",
    tags: ["Withdrawals"],
    summary: "Get withdrawal status by ID",
    description:
      "Fetches a withdrawal owned by the authenticated user. Pass the `withdrawalId` returned by `POST /api/v1/withdrawals` as `{id}`.",
    security: userAuth,
    request: { params: withdrawalIdParam },
    responses: {
      200: {
        description: "Withdrawal details",
        content: { "application/json": { schema: WithdrawalDtoSchema } }
      },
      400: errorResponse("Invalid withdrawal ID", "Invalid uuid"),
      401: errorResponse("Unauthorized", "Unauthorized"),
      403: errorResponse("Forbidden (withdrawal belongs to another user)", "You do not have access to this withdrawal"),
      404: errorResponse("Withdrawal not found", "Withdrawal 550e8400-e29b-41d4-a716-446655440000 not found"),
      429: errorResponse("Rate limit exceeded", "Too many requests, please try again later")
    }
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/admin/withdrawals/{id}/settle",
    tags: ["Admin"],
    summary: "Settle a pending withdrawal (Admin only)",
    description:
      "Requires `role: admin`. Finalizes a pending withdrawal by moving held funds out of the liability hold account.",
    security: userAuth,
    request: { params: withdrawalIdParam },
    responses: {
      200: {
        description: "Withdrawal settled",
        content: { "application/json": { schema: WithdrawalDtoSchema } }
      },
      400: errorResponse("Invalid withdrawal ID", "Invalid uuid"),
      401: errorResponse("Unauthorized", "Unauthorized"),
      403: errorResponse("Forbidden (requires admin role)", "Forbidden"),
      404: errorResponse("Withdrawal not found", "Withdrawal 550e8400-e29b-41d4-a716-446655440000 not found"),
      409: errorResponse("Withdrawal already finalized", "Withdrawal 550e8400-e29b-41d4-a716-446655440000 is already settled"),
      429: errorResponse("Rate limit exceeded", "Too many requests, please try again later")
    }
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/admin/withdrawals/{id}/fail",
    tags: ["Admin"],
    summary: "Fail a pending withdrawal and release held funds (Admin only)",
    description:
      "Requires `role: admin`. Marks a pending withdrawal as failed and posts a compensating ledger entry releasing held funds back to the user's wallet.",
    security: userAuth,
    request: {
      params: withdrawalIdParam,
      body: { content: { "application/json": { schema: FailureReasonBodySchema } } }
    },
    responses: {
      200: {
        description: "Withdrawal failed and hold released",
        content: { "application/json": { schema: WithdrawalDtoSchema } }
      },
      400: errorResponse("Invalid withdrawal ID or payload", "Invalid uuid"),
      401: errorResponse("Unauthorized", "Unauthorized"),
      403: errorResponse("Forbidden (requires admin role)", "Forbidden"),
      404: errorResponse("Withdrawal not found", "Withdrawal 550e8400-e29b-41d4-a716-446655440000 not found"),
      409: errorResponse("Withdrawal already finalized", "Withdrawal 550e8400-e29b-41d4-a716-446655440000 is already failed"),
      429: errorResponse("Rate limit exceeded", "Too many requests, please try again later")
    }
  });
}
