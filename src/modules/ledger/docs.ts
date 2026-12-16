import { z } from "zod";
import type { OpenApiDocsContext } from "../docs/shared.ts";

/**
 * Registers admin ledger reversal and global reconciliation endpoints on the OpenAPI registry.
 */
export function registerLedgerDocs({
  registry,
  userAuth,
  uuidParam,
  errorResponse
}: OpenApiDocsContext): void {
  const ReversalResponseSchema = registry.register(
    "ReversalResponse",
    z.object({
      transactionId: z.string().uuid(),
      referenceId: z.string(),
      reversesTransactionId: z.string().uuid().nullable(),
      description: z.string().nullable()
    })
  );

  const ReconciliationReportSchema = registry.register(
    "ReconciliationReport",
    z.object({
      isBalanced: z.boolean(),
      totalDebits: z.number().int().nonnegative(),
      totalCredits: z.number().int().nonnegative(),
      accountCount: z.number().int().nonnegative(),
      discrepancies: z.array(
        z.object({
          accountId: z.string().uuid(),
          name: z.string(),
          accountType: z.enum(["asset", "liability", "equity", "revenue", "expense"]),
          materializedBalance: z.number().int(),
          computedBalance: z.number().int(),
          difference: z.number().int()
        })
      )
    })
  );

  registry.registerPath({
    method: "post",
    path: "/api/v1/admin/transactions/{id}/reverse",
    tags: ["Admin"],
    summary: "Post an equal-and-opposite reversal for a journal transaction (Admin only)",
    description:
      "Requires `role: admin`. Appends an immutable compensating `REVERSAL` journal transaction swapping all debit/credit entries of `{id}` without mutating historical rows.",
    security: userAuth,
    request: {
      params: uuidParam("Journal transaction UUID (`transactionId` or `journalTransactionId`) to reverse."),
      body: {
        content: {
          "application/json": {
            schema: z.object({ reason: z.string().trim().min(1).optional() })
          }
        }
      }
    },
    responses: {
      201: {
        description: "Reversal journal transaction posted",
        content: { "application/json": { schema: ReversalResponseSchema } }
      },
      400: errorResponse("Invalid transaction ID or payload", "Invalid uuid"),
      401: errorResponse("Unauthorized", "Unauthorized"),
      403: errorResponse("Forbidden (requires admin role)", "Forbidden"),
      404: errorResponse("Transaction not found", "Transaction 550e8400-e29b-41d4-a716-446655440000 not found"),
      409: errorResponse("Transaction already reversed", "Transaction has already been reversed"),
      422: errorResponse("Insufficient balance to reverse", "Insufficient balance"),
      429: errorResponse("Rate limit exceeded", "Too many requests, please try again later")
    }
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/admin/reconciliation",
    tags: ["Admin"],
    summary: "Run global trial-balance and materialized-balance reconciliation (Admin only)",
    description:
      "Requires `role: admin`. Verifies that global debits equal global credits and compares every ledger account's materialized balance against its entry-derived normal balance.",
    security: userAuth,
    responses: {
      200: {
        description: "Global reconciliation report",
        content: { "application/json": { schema: ReconciliationReportSchema } }
      },
      401: errorResponse("Unauthorized", "Unauthorized"),
      403: errorResponse("Forbidden (requires admin role)", "Forbidden"),
      429: errorResponse("Rate limit exceeded", "Too many requests, please try again later")
    }
  });
}
