import { z } from "zod";
import type { OpenApiDocsContext } from "../docs/shared.ts";
import { createTransferSchema } from "./validation.ts";

/**
 * Registers peer-to-peer transfer endpoints on the OpenAPI registry.
 */
export function registerTransferDocs({
  registry,
  userAuth,
  IdempotencyHeaderSchema,
  errorResponse
}: OpenApiDocsContext): void {
  const TransferDtoSchema = registry.register(
    "Transfer",
    z.object({
      transferId: z.string().uuid(),
      fromWalletId: z.string().uuid(),
      toWalletId: z.string().uuid(),
      amountCents: z.number().int().positive().openapi({ example: 2500 }),
      currency: z.string().openapi({ example: "USD" }),
      journalTransactionId: z.string().uuid()
    })
  );

  registry.registerPath({
    method: "post",
    path: "/api/v1/transfers",
    tags: ["Transfers"],
    summary: "Execute an atomic peer-to-peer transfer",
    description:
      "Requires an authenticated sender with sufficient balance, an `Idempotency-Key` header, and an existing recipient `toWalletId` (obtained by registering a second user and calling `GET /api/v1/wallet`).",
    security: userAuth,
    request: {
      headers: IdempotencyHeaderSchema,
      body: { content: { "application/json": { schema: createTransferSchema } } }
    },
    responses: {
      201: {
        description: "Transfer completed (or replayed idempotently)",
        content: { "application/json": { schema: TransferDtoSchema } }
      },
      400: errorResponse(
        "Invalid payload, missing Idempotency-Key, or self-transfer",
        "Cannot transfer funds to your own wallet"
      ),
      401: errorResponse("Unauthorized", "Unauthorized"),
      404: errorResponse(
        "Recipient wallet not found",
        "Recipient wallet 550e8400-e29b-41d4-a716-446655440000 not found"
      ),
      409: errorResponse(
        "Wallet inactive or request with Idempotency-Key in flight",
        "A request with this Idempotency-Key is currently in progress"
      ),
      422: errorResponse(
        "Insufficient balance or Idempotency-Key payload mismatch",
        "Insufficient balance"
      ),
      429: errorResponse("Rate limit exceeded", "Too many requests, please try again later")
    }
  });
}
