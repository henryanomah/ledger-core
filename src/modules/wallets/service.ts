import { eq } from "drizzle-orm";
import type { AppDatabase } from "../../db/client.ts";
import { LedgerService } from "../ledger/service.ts";
import { encodeCursor, type EntryCursor } from "./pagination.ts";
import { wallets } from "./schema.ts";

export class WalletInactiveError extends Error {
  constructor() {
    super("Active wallet not found for user");
    this.name = "WalletInactiveError";
  }
}

export interface WalletRecord {
  walletId: string;
  userId: string;
  ledgerAccountId: string;
  currency: string;
  status: "active" | "frozen" | "closed";
}

export interface WalletSummary {
  walletId: string;
  currency: string;
  status: "active" | "frozen" | "closed";
  availableBalance: number;
}

async function findWalletRecord(
  db: Pick<AppDatabase, "select">,
  condition: ReturnType<typeof eq>
): Promise<WalletRecord | null> {
  const [wallet] = await db
    .select({
      walletId: wallets.id,
      userId: wallets.userId,
      ledgerAccountId: wallets.ledgerAccountId,
      currency: wallets.currency,
      status: wallets.status
    })
    .from(wallets)
    .where(condition);

  return wallet ?? null;
}

/**
 * Fetches a user's wallet record including its linked ledger account ID.
 */
export function getWalletRecordByUserId(
  db: Pick<AppDatabase, "select">,
  userId: string
): Promise<WalletRecord | null> {
  return findWalletRecord(db, eq(wallets.userId, userId));
}

/**
 * Fetches a wallet record by wallet ID.
 */
export function getWalletRecordById(
  db: Pick<AppDatabase, "select">,
  walletId: string
): Promise<WalletRecord | null> {
  return findWalletRecord(db, eq(wallets.id, walletId));
}

/**
 * Atomically provisions a 1:1 USD wallet and non-negative liability ledger account for a new user.
 */
export async function provisionUserWallet(db: AppDatabase, userId: string): Promise<WalletSummary> {
  return db.transaction(async (tx) => {
    const ledgerAccount = await LedgerService.createLedgerAccount(tx, {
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

  const balance = await LedgerService.getLedgerAccountBalance(db, wallet.ledgerAccountId);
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

/**
 * Returns cursor-paginated ledger entries for a user's wallet.
 */
export async function getWalletTransactions(params: {
  db: AppDatabase;
  userId: string;
  limit: number;
  cursor: EntryCursor | undefined;
}) {
  const wallet = await getWalletRecordByUserId(params.db, params.userId);
  if (!wallet) {
    return null;
  }

  const { items, hasMore } = await LedgerService.listAccountEntries({
    db: params.db,
    accountId: wallet.ledgerAccountId,
    limit: params.limit,
    cursor: params.cursor
  });

  const lastItem = items.at(-1);
  const nextCursor =
    hasMore && lastItem ? encodeCursor({ createdAt: lastItem.createdAt, id: lastItem.id }) : null;

  return {
    items: items.map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString()
    })),
    nextCursor
  };
}
