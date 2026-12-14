import { asc, eq, inArray } from "drizzle-orm";
import type { AppDatabase, AppTransaction } from "../../db/client.ts";
import { entries, journalTransactions, ledgerAccounts } from "./schema.ts";
import {
  validateTransactionInput,
  type EntryDirection,
  type PostTransactionInput
} from "./validation.ts";

export type LedgerDbOrTx = Pick<AppDatabase, "insert" | "select" | "update">;

export const SYSTEM_ACCOUNT_NAMES = {
  PLATFORM_CASH_USD: "platform_cash:USD",
  PENDING_WITHDRAWALS_USD: "pending_withdrawals:USD"
} as const;

export class InsufficientBalanceError extends Error {
  constructor(accountId: string) {
    super(`Insufficient balance on ledger account ${accountId}`);
    this.name = "InsufficientBalanceError";
  }
}

export interface CreateLedgerAccountInput {
  name: string;
  accountType: "asset" | "liability" | "equity" | "revenue" | "expense";
  currency?: string;
  allowNegative?: boolean;
}

/**
 * Creates a new ledger account with an initial zero balance.
 */
export async function createLedgerAccount(
  tx: Pick<AppDatabase, "insert">,
  input: CreateLedgerAccountInput
): Promise<typeof ledgerAccounts.$inferSelect> {
  const [account] = await tx
    .insert(ledgerAccounts)
    .values({
      name: input.name,
      accountType: input.accountType,
      currency: input.currency ?? "USD",
      allowNegative: input.allowNegative ?? false,
      balance: 0
    })
    .returning();

  if (!account) {
    throw new Error("Failed to create ledger account");
  }

  return account;
}

/**
 * Reads the current materialized balance (in minor units) of a ledger account.
 */
export async function getLedgerAccountBalance(
  db: Pick<AppDatabase, "select">,
  ledgerAccountId: string
): Promise<number | null> {
  const [row] = await db
    .select({ balance: ledgerAccounts.balance })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.id, ledgerAccountId));

  return row?.balance ?? null;
}

/**
 * Idempotently seeds the core system ledger accounts required for deposits and withdrawal holds.
 */
export async function ensureSystemAccounts(db: LedgerDbOrTx): Promise<{
  platformCash: typeof ledgerAccounts.$inferSelect;
  pendingWithdrawals: typeof ledgerAccounts.$inferSelect;
}> {
  await db
    .insert(ledgerAccounts)
    .values([
      {
        name: SYSTEM_ACCOUNT_NAMES.PLATFORM_CASH_USD,
        accountType: "asset",
        currency: "USD",
        allowNegative: false,
        balance: 0
      },
      {
        name: SYSTEM_ACCOUNT_NAMES.PENDING_WITHDRAWALS_USD,
        accountType: "liability",
        currency: "USD",
        allowNegative: false,
        balance: 0
      }
    ])
    .onConflictDoNothing({ target: ledgerAccounts.name });

  const rows = await db
    .select()
    .from(ledgerAccounts)
    .where(
      inArray(ledgerAccounts.name, [
        SYSTEM_ACCOUNT_NAMES.PLATFORM_CASH_USD,
        SYSTEM_ACCOUNT_NAMES.PENDING_WITHDRAWALS_USD
      ])
    );

  const platformCash = rows.find((r) => r.name === SYSTEM_ACCOUNT_NAMES.PLATFORM_CASH_USD);
  const pendingWithdrawals = rows.find(
    (r) => r.name === SYSTEM_ACCOUNT_NAMES.PENDING_WITHDRAWALS_USD
  );

  if (!platformCash || !pendingWithdrawals) {
    throw new Error("Failed to seed system ledger accounts");
  }

  return { platformCash, pendingWithdrawals };
}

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

  const [transaction] = await tx
    .insert(journalTransactions)
    .values({
      referenceId: input.referenceId,
      description: input.description ?? null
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
        currency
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

  if ("transaction" in dbOrTx && typeof dbOrTx.transaction === "function") {
    return (dbOrTx as AppDatabase).transaction((tx) =>
      runPostTransactionInTx(tx, input, currency)
    );
  }

  return runPostTransactionInTx(dbOrTx as LedgerDbOrTx, input, currency);
}

export const LedgerService = {
  createLedgerAccount,
  getLedgerAccountBalance,
  ensureSystemAccounts,
  postTransaction
};
