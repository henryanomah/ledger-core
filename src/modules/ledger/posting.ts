import { asc, eq, inArray } from "drizzle-orm";
import type { AppDatabase, AppTransaction } from "../../db/client.ts";
import { recordLedgerTransaction } from "../../config/metrics.ts";
import type { LedgerDbOrTx } from "./accounts.ts";
import { InsufficientBalanceError } from "./errors.ts";
import { entries, journalTransactions, ledgerAccounts } from "./schema.ts";
import {
  validateTransactionInput,
  type EntryDirection,
  type PostTransactionInput
} from "./validation.ts";

function computeBalanceDelta(
  accountType: typeof ledgerAccounts.$inferSelect.accountType,
  direction: EntryDirection,
  amount: number
): number {
  const isDebitNormal = accountType === "asset" || accountType === "expense";
  if (isDebitNormal) {
    return direction === "debit" ? amount : -amount;
  }
  return direction === "credit" ? amount : -amount;
}

async function runPostTransactionInTx(
  tx: LedgerDbOrTx,
  input: PostTransactionInput,
  currency: string
) {
  const sortedAccountIds = [...new Set(input.entries.map((entry) => entry.accountId))].sort();

  const lockedAccounts = await tx
    .select()
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts.id, sortedAccountIds))
    .orderBy(asc(ledgerAccounts.id))
    .for("update");

  if (lockedAccounts.length !== sortedAccountIds.length) {
    throw new Error("One or more ledger accounts do not exist");
  }

  const accountById = new Map(lockedAccounts.map((acc) => [acc.id, acc]));
  const deltaByAccountId = new Map<string, number>();

  for (const entry of input.entries) {
    const account = accountById.get(entry.accountId)!;
    if (account.currency !== currency) {
      throw new Error(
        `Account ${account.id} currency ${account.currency} does not match ${currency}`
      );
    }

    const delta = computeBalanceDelta(account.accountType, entry.direction, entry.amount);
    deltaByAccountId.set(account.id, (deltaByAccountId.get(account.id) ?? 0) + delta);
  }

  for (const [accountId, delta] of deltaByAccountId) {
    const account = accountById.get(accountId)!;
    const nextBalance = account.balance + delta;
    if (!account.allowNegative && nextBalance < 0) {
      throw new InsufficientBalanceError(accountId);
    }
  }

  const postedAt = new Date();
  const [transaction] = await tx
    .insert(journalTransactions)
    .values({
      referenceId: input.referenceId,
      description: input.description ?? null,
      reversesTransactionId: input.reversesTransactionId ?? null,
      createdAt: postedAt
    })
    .returning();

  if (!transaction) {
    throw new Error("Failed to insert journal transaction");
  }

  const insertedEntries = await tx
    .insert(entries)
    .values(
      input.entries.map((entry) => ({
        transactionId: transaction.id,
        accountId: entry.accountId,
        direction: entry.direction,
        amount: entry.amount,
        currency,
        createdAt: postedAt
      }))
    )
    .returning();

  for (const [accountId, delta] of deltaByAccountId) {
    const account = accountById.get(accountId)!;
    await tx
      .update(ledgerAccounts)
      .set({ balance: account.balance + delta })
      .where(eq(ledgerAccounts.id, accountId));
  }

  return { transaction, entries: insertedEntries };
}

/**
 * Sole write boundary for all double-entry ledger postings.
 * Validates invariants, locks participating accounts in ascending ID order,
 * enforces allow_negative, inserts journal/entry rows, and updates materialized balances.
 */
export async function postTransaction(
  dbOrTx: AppDatabase | AppTransaction,
  input: PostTransactionInput
) {
  const { currency } = validateTransactionInput(input);
  const kind = input.reversesTransactionId ? "reversal" : "posting";

  try {
    const result =
      "transaction" in dbOrTx && typeof dbOrTx.transaction === "function"
        ? await (dbOrTx as AppDatabase).transaction((tx) =>
            runPostTransactionInTx(tx, input, currency)
          )
        : await runPostTransactionInTx(dbOrTx as LedgerDbOrTx, input, currency);

    recordLedgerTransaction(kind, "success");
    return result;
  } catch (error) {
    recordLedgerTransaction(
      kind,
      error instanceof InsufficientBalanceError ? "insufficient_balance" : "error"
    );
    throw error;
  }
}
