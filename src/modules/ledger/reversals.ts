import { eq } from "drizzle-orm";
import type { AppDatabase } from "../../db/client.ts";
import { TransactionAlreadyReversedError, TransactionNotFoundError } from "./errors.ts";
import { postTransaction } from "./posting.ts";
import { entries, journalTransactions } from "./schema.ts";
import { buildReversalEntries, type PostTransactionInput } from "./validation.ts";

function isPgUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const err = error as { code?: unknown; cause?: unknown };
  if (err.code === "23505") {
    return true;
  }
  if (typeof err.cause === "object" && err.cause !== null) {
    return (err.cause as { code?: unknown }).code === "23505";
  }
  return false;
}

/**
 * Posts an equal-and-opposite REVERSAL journal transaction for an existing transaction.
 */
export async function reverseTransaction(params: {
  db: AppDatabase;
  transactionId: string;
  reason?: string;
}) {
  return params.db.transaction(async (tx) => {
    const [originalTx] = await tx
      .select()
      .from(journalTransactions)
      .where(eq(journalTransactions.id, params.transactionId));

    if (!originalTx) {
      throw new TransactionNotFoundError(params.transactionId);
    }

    const [existingReversal] = await tx
      .select({ id: journalTransactions.id })
      .from(journalTransactions)
      .where(eq(journalTransactions.reversesTransactionId, params.transactionId));

    if (existingReversal) {
      throw new TransactionAlreadyReversedError(params.transactionId);
    }

    const originalEntries = await tx
      .select()
      .from(entries)
      .where(eq(entries.transactionId, params.transactionId));

    const reversalEntries = buildReversalEntries(originalEntries);
    const input: PostTransactionInput = {
      referenceId: `reversal:${params.transactionId}`,
      description: params.reason ?? `Reversal of ${params.transactionId}`,
      reversesTransactionId: params.transactionId,
      entries: reversalEntries
    };

    try {
      return await postTransaction(tx, input);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new TransactionAlreadyReversedError(params.transactionId);
      }
      throw error;
    }
  });
}
