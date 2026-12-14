import { eq } from "drizzle-orm";
import type { AppDatabase } from "../../db/client.ts";
import { createLedgerAccount, getLedgerAccountBalance } from "../ledger/service.ts";
import { wallets } from "./schema.ts";

export interface WalletSummary {
  walletId: string;
  currency: string;
  status: "active" | "frozen" | "closed";
  availableBalance: number;
}

/**
 * Atomically provisions a 1:1 USD wallet and non-negative liability ledger account for a new user.
 */
export async function provisionUserWallet(db: AppDatabase, userId: string): Promise<WalletSummary> {
  return db.transaction(async (tx) => {
    const ledgerAccount = await createLedgerAccount(tx, {
      name: `user:${userId}:USD`,
      accountType: "liability",
      currency: "USD",
      allowNegative: false
    });

    const [wallet] = await tx
      .insert(wallets)
      .values({
        userId,
        ledgerAccountId: ledgerAccount.id,
        currency: "USD",
        status: "active"
      })
      .returning();

    if (!wallet) {
      throw new Error("Failed to create wallet");
    }

    return {
      walletId: wallet.id,
      currency: wallet.currency,
      status: wallet.status,
      availableBalance: ledgerAccount.balance
    };
  });
}

/**
 * Fetches the wallet summary and available balance (in minor units) for a user.
 */
export async function getWalletByUserId(
  db: AppDatabase,
  userId: string
): Promise<WalletSummary | null> {
  const [wallet] = await db
    .select({
      walletId: wallets.id,
      ledgerAccountId: wallets.ledgerAccountId,
      currency: wallets.currency,
      status: wallets.status
    })
    .from(wallets)
    .where(eq(wallets.userId, userId));

  if (!wallet) {
    return null;
  }

  const balance = await getLedgerAccountBalance(db, wallet.ledgerAccountId);
  if (balance === null) {
    return null;
  }

  return {
    walletId: wallet.walletId,
    currency: wallet.currency,
    status: wallet.status,
    availableBalance: balance
  };
}
