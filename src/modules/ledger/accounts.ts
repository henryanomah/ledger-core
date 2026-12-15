import { eq, inArray } from "drizzle-orm";
import type { AppDatabase } from "../../db/client.ts";
import { ledgerAccounts } from "./schema.ts";

export type LedgerDbOrTx = Pick<AppDatabase, "insert" | "select" | "update">;

export const SYSTEM_ACCOUNT_NAMES = {
  PLATFORM_CASH_USD: "platform_cash:USD",
  PENDING_WITHDRAWALS_USD: "pending_withdrawals:USD"
} as const;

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
