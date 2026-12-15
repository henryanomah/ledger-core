import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type Stripe from "stripe";
import type { AppDatabase, AppTransaction } from "../../db/client.ts";
import { LedgerService } from "../ledger/service.ts";
import {
  WalletInactiveError,
  getWalletRecordById,
  getWalletRecordByUserId,
  type WalletRecord
} from "../wallets/service.ts";
export { WalletInactiveError };
import type { DepositProvider } from "./provider.ts";
import { deposits, stripeWebhookEvents } from "./schema.ts";

export class DepositNotFoundError extends Error {
  constructor(depositId: string) {
    super(`Deposit ${depositId} not found`);
    this.name = "DepositNotFoundError";
  }
}

export class DepositForbiddenError extends Error {
  constructor() {
    super("You do not have access to this deposit");
    this.name = "DepositForbiddenError";
  }
}

export class DepositAlreadyFinalizedError extends Error {
  constructor(depositId: string, status: string) {
    super(`Deposit ${depositId} is already ${status}`);
    this.name = "DepositAlreadyFinalizedError";
  }
}

export interface DepositDto {
  depositId: string;
  walletId: string;
  amountCents: number;
  currency: string;
  status: "pending" | "succeeded" | "failed";
  provider: string;
  providerReference: string | null;
  journalTransactionId: string | null;
  failureReason: string | null;
}

function toDto(row: typeof deposits.$inferSelect): DepositDto {
  return {
    depositId: row.id,
    walletId: row.walletId,
    amountCents: row.amount,
    currency: row.currency,
    status: row.status,
    provider: row.provider,
    providerReference: row.providerReference,
    journalTransactionId: row.journalTransactionId,
    failureReason: row.failureReason
  };
}

async function lockPendingDeposit(
  tx: AppTransaction,
  depositId: string,
  userId?: string
): Promise<{ deposit: typeof deposits.$inferSelect; wallet: WalletRecord }> {
  const [deposit] = await tx
    .select()
    .from(deposits)
    .where(eq(deposits.id, depositId))
    .for("update");

  if (!deposit) {
    throw new DepositNotFoundError(depositId);
  }

  const wallet = await getWalletRecordById(tx, deposit.walletId);
  if (!wallet) {
    throw new WalletInactiveError();
  }

  if (userId && wallet.userId !== userId) {
    throw new DepositForbiddenError();
  }

  if (deposit.status !== "pending") {
    throw new DepositAlreadyFinalizedError(deposit.id, deposit.status);
  }

  return { deposit, wallet };
}

/**
 * Creates a pending deposit record inside the caller's transaction using the configured DepositProvider.
 */
export async function createDeposit(params: {
  tx: AppTransaction;
  userId: string;
  amountCents: number;
  currency: string;
  provider: DepositProvider;
}): Promise<DepositDto> {
  const wallet = await getWalletRecordByUserId(params.tx, params.userId);
  if (!wallet || wallet.status !== "active") {
    throw new WalletInactiveError();
  }

  const depositId = randomUUID();
  const intent = await params.provider.createIntent({
    depositId,
    amountCents: params.amountCents,
    currency: params.currency
  });

  const [inserted] = await params.tx
    .insert(deposits)
    .values({
      id: depositId,
      walletId: wallet.walletId,
      amount: params.amountCents,
      currency: params.currency,
      status: "pending",
      provider: params.provider.name,
      providerReference: intent.providerReference
    })
    .returning();

  if (!inserted) {
    throw new Error("Failed to create deposit");
  }

  return toDto(inserted);
}

/**
 * Fetches a deposit and verifies that the authenticated user owns its target wallet.
 */
export async function getDepositForUser(params: {
  db: AppDatabase;
  depositId: string;
  userId: string;
}): Promise<DepositDto> {
  const [deposit] = await params.db
    .select()
    .from(deposits)
    .where(eq(deposits.id, params.depositId));

  if (!deposit) {
    throw new DepositNotFoundError(params.depositId);
  }

  const wallet = await getWalletRecordById(params.db, deposit.walletId);
  if (!wallet || wallet.userId !== params.userId) {
    throw new DepositForbiddenError();
  }

  return toDto(deposit);
}

async function settleDepositInTx(
  tx: AppTransaction,
  deposit: typeof deposits.$inferSelect,
  wallet: WalletRecord
): Promise<DepositDto> {
  const { platformCash } = await LedgerService.ensureSystemAccounts(tx);

  const posted = await LedgerService.postTransaction(tx, {
    referenceId: `deposit:${deposit.id}`,
    description: `Deposit ${deposit.id}`,
    entries: [
      {
        accountId: platformCash.id,
        direction: "debit",
        amount: deposit.amount,
        currency: deposit.currency
      },
      {
        accountId: wallet.ledgerAccountId,
        direction: "credit",
        amount: deposit.amount,
        currency: deposit.currency
      }
    ]
  });

  const [updated] = await tx
    .update(deposits)
    .set({
      status: "succeeded",
      journalTransactionId: posted.transaction.id,
      updatedAt: new Date()
    })
    .where(eq(deposits.id, deposit.id))
    .returning();

  if (!updated) {
    throw new Error("Failed to update deposit");
  }

  return toDto(updated);
}

async function failDepositInTx(
  tx: AppTransaction,
  deposit: typeof deposits.$inferSelect,
  reason: string
): Promise<DepositDto> {
  const [updated] = await tx
    .update(deposits)
    .set({
      status: "failed",
      failureReason: reason,
      updatedAt: new Date()
    })
    .where(eq(deposits.id, deposit.id))
    .returning();

  if (!updated) {
    throw new Error("Failed to update deposit");
  }

  return toDto(updated);
}

/**
 * Atomically settles a pending deposit (PENDING -> SUCCEEDED) and posts DR Platform Cash / CR User Wallet.
 */
export async function settleDeposit(params: {
  db: AppDatabase;
  depositId: string;
  userId?: string;
}): Promise<DepositDto> {
  return params.db.transaction(async (tx) => {
    const { deposit, wallet } = await lockPendingDeposit(tx, params.depositId, params.userId);
    return settleDepositInTx(tx, deposit, wallet);
  });
}

/**
 * Transitions a pending deposit to FAILED with a reason and creates zero ledger entries.
 */
export async function failDeposit(params: {
  db: AppDatabase;
  depositId: string;
  reason: string;
  userId?: string;
}): Promise<DepositDto> {
  return params.db.transaction(async (tx) => {
    const { deposit } = await lockPendingDeposit(tx, params.depositId, params.userId);
    return failDepositInTx(tx, deposit, params.reason);
  });
}

/**
 * Processes a verified Stripe webhook event with two-layer deduplication:
 * 1) stripe_webhook_events(event_id PK) prevents duplicate event processing,
 * 2) FOR UPDATE + status === "pending" on deposits prevents duplicate PaymentIntent settlement.
 */
export async function processStripeWebhookEvent(params: {
  db: AppDatabase;
  event: Stripe.Event;
}): Promise<{ duplicate: boolean }> {
  const { event } = params;
  const paymentIntent =
    event.type === "payment_intent.succeeded" || event.type === "payment_intent.payment_failed"
      ? (event.data.object as Stripe.PaymentIntent)
      : null;

  return params.db.transaction(async (tx) => {
    const [insertedEvent] = await tx
      .insert(stripeWebhookEvents)
      .values({
        eventId: event.id,
        eventType: event.type,
        paymentIntentId: paymentIntent?.id ?? null
      })
      .onConflictDoNothing({ target: stripeWebhookEvents.eventId })
      .returning();

    if (!insertedEvent) {
      return { duplicate: true };
    }

    if (!paymentIntent) {
      return { duplicate: false };
    }

    const [deposit] = await tx
      .select()
      .from(deposits)
      .where(
        and(eq(deposits.provider, "stripe"), eq(deposits.providerReference, paymentIntent.id))
      )
      .for("update");

    if (!deposit || deposit.status !== "pending") {
      return { duplicate: false };
    }

    if (event.type === "payment_intent.succeeded") {
      if (
        paymentIntent.amount !== deposit.amount ||
        paymentIntent.currency.toUpperCase() !== deposit.currency.toUpperCase()
      ) {
        throw new Error(
          `Stripe PaymentIntent ${paymentIntent.id} amount/currency mismatch for deposit ${deposit.id}`
        );
      }

      const wallet = await getWalletRecordById(tx, deposit.walletId);
      if (!wallet) {
        throw new WalletInactiveError();
      }
      await settleDepositInTx(tx, deposit, wallet);
    } else if (event.type === "payment_intent.payment_failed") {
      const reason = paymentIntent.last_payment_error?.message ?? "Stripe payment failed";
      await failDepositInTx(tx, deposit, reason);
    }

    return { duplicate: false };
  });
}
