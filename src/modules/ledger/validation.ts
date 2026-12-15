export type EntryDirection = "debit" | "credit";

export interface EntryInput {
  accountId: string;
  direction: EntryDirection;
  amount: number;
  currency?: string;
}

export interface PostTransactionInput {
  referenceId: string;
  description?: string;
  reversesTransactionId?: string;
  entries: EntryInput[];
}

export class LedgerValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerValidationError";
  }
}

/**
 * Validates double-entry invariants for a journal transaction before acquiring database locks.
 */
export function validateTransactionInput(input: PostTransactionInput): { currency: string } {
  if (!input.referenceId || input.referenceId.trim().length === 0) {
    throw new LedgerValidationError("Transaction referenceId must be non-empty");
  }

  if (input.entries.length < 2) {
    throw new LedgerValidationError("Journal transaction must have at least 2 entries");
  }

  const currency = input.entries[0]!.currency ?? "USD";
  let debitTotal = 0;
  let creditTotal = 0;

  for (const entry of input.entries) {
    if (!Number.isSafeInteger(entry.amount) || entry.amount <= 0) {
      throw new LedgerValidationError("Entry amount must be a positive integer in minor units");
    }

    const entryCurrency = entry.currency ?? "USD";
    if (entryCurrency !== currency) {
      throw new LedgerValidationError(
        `All entries must share the same currency (expected ${currency}, got ${entryCurrency})`
      );
    }

    if (entry.direction === "debit") {
      debitTotal += entry.amount;
    } else {
      creditTotal += entry.amount;
    }
  }

  if (debitTotal !== creditTotal) {
    throw new LedgerValidationError(
      `Journal transaction must be balanced (debits=${debitTotal}, credits=${creditTotal})`
    );
  }

  return { currency };
}

/**
 * Produces an equal-and-opposite entry list by swapping debit and credit directions.
 */
export function buildReversalEntries(
  originalEntries: Array<{
    accountId: string;
    direction: EntryDirection;
    amount: number;
    currency: string;
  }>
): EntryInput[] {
  return originalEntries.map((entry) => ({
    accountId: entry.accountId,
    direction: entry.direction === "debit" ? "credit" : "debit",
    amount: entry.amount,
    currency: entry.currency
  }));
}
