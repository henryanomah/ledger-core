import { eq } from "drizzle-orm";
import type { AppDatabase } from "../../db/client.ts";
import { ledgerAccounts } from "./schema.ts";

export type LedgerDbOrTx = Pick<AppDatabase, "insert">;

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
  tx: LedgerDbOrTx,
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
