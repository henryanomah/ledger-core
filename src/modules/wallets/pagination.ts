import { z } from "zod";

export interface EntryCursor {
  createdAt: Date;
  id: string;
}

const cursorPayloadSchema = z.object({
  createdAt: z.string().datetime(),
  id: z.string().uuid()
});

export const walletTransactionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).optional()
});

/**
 * Encodes a keyset cursor `(createdAt, id)` as an opaque base64url token.
 */
export function encodeCursor(cursor: EntryCursor): string {
  const payload = JSON.stringify({
    createdAt: cursor.createdAt.toISOString(),
    id: cursor.id
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

/**
 * Decodes and validates an opaque base64url keyset cursor.
 */
export function decodeCursor(token: string): EntryCursor {
  const rawJson = Buffer.from(token, "base64url").toString("utf8");
  const parsed = cursorPayloadSchema.parse(JSON.parse(rawJson));
  return {
    createdAt: new Date(parsed.createdAt),
    id: parsed.id
  };
}

/**
 * Parses and validates cursor-pagination query parameters for wallet transaction history.
 */
export function parseWalletTransactionsQuery(rawQuery: unknown): {
  limit: number;
  cursor: EntryCursor | undefined;
} {
  const parsed = walletTransactionsQuerySchema.parse(rawQuery);
  return {
    limit: parsed.limit,
    cursor: parsed.cursor ? decodeCursor(parsed.cursor) : undefined
  };
}
