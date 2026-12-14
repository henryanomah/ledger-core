import { randomUUID } from "node:crypto";
import type { AppTransaction } from "../../db/client.ts";
import { LedgerService } from "../ledger/service.ts";
import {
  WalletInactiveError,
  getWalletRecordById,
  getWalletRecordByUserId
} from "../wallets/service.ts";
import { transfers } from "./schema.ts";

export class SelfTransferError extends Error {
  constructor() {
    super("Cannot transfer funds to your own wallet");
    this.name = "SelfTransferError";
  }
}

export class RecipientWalletNotFoundError extends Error {
  constructor(walletId: string) {
    super(`Recipient wallet ${walletId} not found`);
    this.name = "RecipientWalletNotFoundError";
  }
}

export interface TransferDto {
  transferId: string;
  fromWalletId: string;
  toWalletId: string;
  amountCents: number;
  currency: string;
  journalTransactionId: string;
}

/**
 * Executes an atomic peer-to-peer transfer between the authenticated sender's wallet
 * and a recipient wallet via LedgerService.postTransaction.
 */
export async function executeTransfer(params: {
  tx: AppTransaction;
  senderUserId: string;
  toWalletId: string;
  amountCents: number;
  currency: string;
}): Promise<TransferDto> {
  const senderWallet = await getWalletRecordByUserId(params.tx, params.senderUserId);
  if (!senderWallet || senderWallet.status !== "active") {
    throw new WalletInactiveError();
  }

  if (senderWallet.walletId === params.toWalletId) {
    throw new SelfTransferError();
  }

  const recipientWallet = await getWalletRecordById(params.tx, params.toWalletId);
  if (!recipientWallet) {
    throw new RecipientWalletNotFoundError(params.toWalletId);
  }
  if (recipientWallet.status !== "active") {
    throw new WalletInactiveError();
  }

  const transferId = randomUUID();
  const posted = await LedgerService.postTransaction(params.tx, {
    referenceId: `transfer:${transferId}`,
    description: `Transfer ${senderWallet.walletId} -> ${recipientWallet.walletId}`,
    entries: [
      {
        accountId: senderWallet.ledgerAccountId,
        direction: "debit",
        amount: params.amountCents,
        currency: params.currency
      },
      {
        accountId: recipientWallet.ledgerAccountId,
        direction: "credit",
        amount: params.amountCents,
        currency: params.currency
      }
    ]
  });

  const [inserted] = await params.tx
    .insert(transfers)
    .values({
      id: transferId,
      fromWalletId: senderWallet.walletId,
      toWalletId: recipientWallet.walletId,
      amount: params.amountCents,
      currency: params.currency,
      journalTransactionId: posted.transaction.id
    })
    .returning();

  if (!inserted) {
    throw new Error("Failed to record transfer");
  }

  return {
    transferId: inserted.id,
    fromWalletId: inserted.fromWalletId,
    toWalletId: inserted.toWalletId,
    amountCents: inserted.amount,
    currency: inserted.currency,
    journalTransactionId: inserted.journalTransactionId
  };
}
