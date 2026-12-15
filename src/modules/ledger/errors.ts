export class InsufficientBalanceError extends Error {
  constructor(accountId: string) {
    super(`Insufficient balance on ledger account ${accountId}`);
    this.name = "InsufficientBalanceError";
  }
}

export class TransactionNotFoundError extends Error {
  constructor(transactionId: string) {
    super(`Journal transaction ${transactionId} not found`);
    this.name = "TransactionNotFoundError";
  }
}

export class TransactionAlreadyReversedError extends Error {
  constructor(transactionId: string) {
    super(`Journal transaction ${transactionId} has already been reversed`);
    this.name = "TransactionAlreadyReversedError";
  }
}
