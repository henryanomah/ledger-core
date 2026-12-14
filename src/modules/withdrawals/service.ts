import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppDatabase, AppTransaction } from "../../db/client.ts";
import { LedgerService } from "../ledger/service.ts";
import {
  WalletInactiveError,
  getWalletRecordById,
  getWalletRecordByUserId,
  type WalletRecord
} from "../wallets/service.ts";
import { SimulatedWithdrawalProvider, type WithdrawalProvider } from "./provider.ts";
import { withdrawals } from "./schema.ts";

export class WithdrawalNotFoundError extends Error {
  constructor(withdrawalId: string) {
    super(`Withdrawal ${withdrawalId} not found`);
    this.name = "WithdrawalNotFoundError";
  }
}

export class WithdrawalForbiddenError extends Error {
  constructor() {
    super("You do not have access to this withdrawal");
    this.name = "WithdrawalForbiddenError";
  }
}

export class WithdrawalAlreadyFinalizedError extends Error {
  constructor(withdrawalId: string, status: string) {
    super(`Withdrawal ${withdrawalId} is already ${status}`);
    this.name = "WithdrawalAlreadyFinalizedError";
  }
}

export interface WithdrawalDto {
  withdrawalId: string;
  walletId: string;
  amountCents: number;
  currency: string;
  status: "pending" | "settled" | "failed";
  holdTransactionId: string;
  settlementTransactionId: string | null;
  failureReason: string | null;
}

function toDto(row: typeof withdrawals.$inferSelect): WithdrawalDto {
  return {
    withdrawalId: row.id,
    walletId: row.walletId,
    amountCents: row.amount,
    currency: row.currency,
    status: row.status,
    holdTransactionId: row.holdTransactionId,
    settlementTransactionId: row.settlementTransactionId,
    failureReason: row.failureReason
  };
}

async function lockPendingWithdrawal(
  tx: AppTransaction,
  withdrawalId: string
): Promise<{ withdrawal: typeof withdrawals.$inferSelect; wallet: WalletRecord }> {
  const [withdrawal] = await tx
    .select()
    .from(withdrawals)
    .where(eq(withdrawals.id, withdrawalId))
    .for("update");

  if (!withdrawal) {
    throw new WithdrawalNotFoundError(withdrawalId);
  }

  const wallet = await getWalletRecordById(tx, withdrawal.walletId);
  if (!wallet) {
    throw new WalletInactiveError();
  }

  if (withdrawal.status !== "pending") {
    throw new WithdrawalAlreadyFinalizedError(withdrawal.id, withdrawal.status);
  }

  return { withdrawal, wallet };
}

/**
 * Initiates a withdrawal by posting a WITHDRAWAL_HOLD (DR User Wallet, CR Pending Withdrawals Clearing).
 */
export async function createWithdrawal(params: {
  tx: AppTransaction;
  userId: string;
  amountCents: number;
  currency: string;
  provider?: WithdrawalProvider;
}): Promise<WithdrawalDto> {
  const wallet = await getWalletRecordByUserId(params.tx, params.userId);
  if (!wallet || wallet.status !== "active") {
    throw new WalletInactiveError();
  }

  const withdrawalId = randomUUID();
  const provider = params.provider ?? new SimulatedWithdrawalProvider();
  await provider.initiatePayout({
    withdrawalId,
    amountCents: params.amountCents,
    currency: params.currency
  });

  const { pendingWithdrawals } = await LedgerService.ensureSystemAccounts(params.tx);

  const posted = await LedgerService.postTransaction(params.tx, {
    referenceId: `withdrawal-hold:${withdrawalId}`,
    description: `Withdrawal hold ${withdrawalId}`,
    entries: [
      {
        accountId: wallet.ledgerAccountId,
        direction: "debit",
        amount: params.amountCents,
        currency: params.currency
      },
      {
        accountId: pendingWithdrawals.id,
        direction: "credit",
        amount: params.amountCents,
        currency: params.currency
      }
    ]
  });

  const [inserted] = await params.tx
    .insert(withdrawals)
    .values({
      id: withdrawalId,
      walletId: wallet.walletId,
      amount: params.amountCents,
      currency: params.currency,
      status: "pending",
      holdTransactionId: posted.transaction.id
    })
    .returning();

  if (!inserted) {
    throw new Error("Failed to create withdrawal");
  }

  return toDto(inserted);
}

/**
 * Fetches a withdrawal and verifies wallet ownership.
 */
export async function getWithdrawalForUser(params: {
  db: AppDatabase;
  withdrawalId: string;
  userId: string;
}): Promise<WithdrawalDto> {
  const [withdrawal] = await params.db
    .select()
    .from(withdrawals)
    .where(eq(withdrawals.id, params.withdrawalId));

  if (!withdrawal) {
    throw new WithdrawalNotFoundError(params.withdrawalId);
  }

  const wallet = await getWalletRecordById(params.db, withdrawal.walletId);
  if (!wallet || wallet.userId !== params.userId) {
    throw new WithdrawalForbiddenError();
  }

  return toDto(withdrawal);
}

async function finalizeWithdrawal(params: {
  db: AppDatabase;
  withdrawalId: string;
  targetStatus: "settled" | "failed";
  failureReason: string | null;
}): Promise<WithdrawalDto> {
  return params.db.transaction(async (tx) => {
    const { withdrawal, wallet } = await lockPendingWithdrawal(tx, params.withdrawalId);
    const { platformCash, pendingWithdrawals } = await LedgerService.ensureSystemAccounts(tx);

    const creditAccountId =
      params.targetStatus === "settled" ? platformCash.id : wallet.ledgerAccountId;
    const referencePrefix =
      params.targetStatus === "settled" ? "withdrawal-settle" : "withdrawal-release";

    const posted = await LedgerService.postTransaction(tx, {
      referenceId: `${referencePrefix}:${withdrawal.id}`,
      description: `${referencePrefix} ${withdrawal.id}`,
      entries: [
        {
          accountId: pendingWithdrawals.id,
          direction: "debit",
          amount: withdrawal.amount,
          currency: withdrawal.currency
        },
        {
          accountId: creditAccountId,
          direction: "credit",
          amount: withdrawal.amount,
          currency: withdrawal.currency
        }
      ]
    });

    const [updated] = await tx
      .update(withdrawals)
      .set({
        status: params.targetStatus,
        settlementTransactionId: posted.transaction.id,
        failureReason: params.failureReason,
        updatedAt: new Date()
      })
      .where(eq(withdrawals.id, withdrawal.id))
      .returning();

    if (!updated) {
      throw new Error(`Failed to mark withdrawal as ${params.targetStatus}`);
    }

    return toDto(updated);
  });
}

/**
 * Admin-only: settles a pending withdrawal (PENDING -> SETTLED) via DR Pending Clearing / CR Platform Cash.
 */
export function settleWithdrawal(params: {
  db: AppDatabase;
  withdrawalId: string;
}): Promise<WithdrawalDto> {
  return finalizeWithdrawal({
    db: params.db,
    withdrawalId: params.withdrawalId,
    targetStatus: "settled",
    failureReason: null
  });
}

/**
 * Admin-only: fails a pending withdrawal (PENDING -> FAILED) and releases held funds back to the user's wallet.
 */
export function failWithdrawal(params: {
  db: AppDatabase;
  withdrawalId: string;
  reason: string;
}): Promise<WithdrawalDto> {
  return finalizeWithdrawal({
    db: params.db,
    withdrawalId: params.withdrawalId,
    targetStatus: "failed",
    failureReason: params.reason
  });
}
