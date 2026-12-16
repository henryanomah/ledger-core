import { z } from "zod";
import type { OpenApiDocsContext } from "../docs/shared.ts";
import { walletTransactionsQuerySchema } from "./pagination.ts";

/**
 * Registers wallet balance and cursor-paginated transaction history endpoints on the OpenAPI registry.
 */
export function registerWalletDocs({ registry, userAuth, errorResponse }: OpenApiDocsContext): void {
  const WalletSummarySchema = registry.register(
    "WalletSummary",
    z.object({
      walletId: z.string().uuid(),
      currency: z.string().openapi({ example: "USD" }),
      status: z.enum(["active", "frozen", "closed"]),
      availableBalance: z.number().int().nonnegative().openapi({
        description: "Available balance in minor units (cents)",
        example: 15000
      })
    })
  );

  const AccountEntryItemSchema = registry.register(
    "AccountEntryItem",
    z.object({
      id: z.string().uuid(),
      transactionId: z.string().uuid(),
      transactionType: z.enum([
        "DEPOSIT",
        "TRANSFER",
        "WITHDRAWAL_HOLD",
        "WITHDRAWAL_SETTLE",
        "WITHDRAWAL_RELEASE",
        "REVERSAL",
        "LEDGER_POSTING"
      ]),
      direction: z.enum(["debit", "credit"]),
      amountCents: z.number().int().positive(),
      currency: z.string().openapi({ example: "USD" }),
      description: z.string().nullable(),
      createdAt: z.string().datetime()
    })
  );

  const WalletTransactionsPageSchema = registry.register(
    "WalletTransactionsPage",
    z.object({
      items: z.array(AccountEntryItemSchema),
      nextCursor: z.string().nullable().openapi({
        description: "Opaque base64url keyset cursor for the next page, or null when exhausted."
      })
    })
  );

  registry.registerPath({
    method: "get",
    path: "/api/v1/wallet",
    tags: ["Wallets"],
    summary: "Get authenticated user's wallet and available balance",
    security: userAuth,
    responses: {
      200: {
        description: "Wallet summary",
        content: { "application/json": { schema: WalletSummarySchema } }
      },
      401: errorResponse("Unauthorized"),
      404: errorResponse("Wallet not found"),
      429: errorResponse("Rate limit exceeded")
    }
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/wallet/transactions",
    tags: ["Wallets"],
    summary: "List cursor-paginated ledger entries for the authenticated user's wallet",
    security: userAuth,
    request: {
      query: walletTransactionsQuerySchema
    },
    responses: {
      200: {
        description: "Paginated wallet ledger entries",
        content: { "application/json": { schema: WalletTransactionsPageSchema } }
      },
      400: errorResponse("Invalid pagination query parameters"),
      401: errorResponse("Unauthorized"),
      404: errorResponse("Wallet not found"),
      429: errorResponse("Rate limit exceeded")
    }
  });
}
