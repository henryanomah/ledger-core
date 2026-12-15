import {
  createLedgerAccount,
  ensureSystemAccounts,
  getLedgerAccountBalance
} from "./accounts.ts";
import { postTransaction } from "./posting.ts";
import { listAccountEntries } from "./queries.ts";
import { reconcileLedger } from "./reconciliation.ts";
import { reverseTransaction } from "./reversals.ts";

export {
  SYSTEM_ACCOUNT_NAMES,
  createLedgerAccount,
  ensureSystemAccounts,
  getLedgerAccountBalance,
  type CreateLedgerAccountInput,
  type LedgerDbOrTx
} from "./accounts.ts";
export {
  InsufficientBalanceError,
  TransactionAlreadyReversedError,
  TransactionNotFoundError
} from "./errors.ts";
export { postTransaction } from "./posting.ts";
export { listAccountEntries, type AccountEntryItem } from "./queries.ts";
export {
  computeReconciliationReport,
  reconcileLedger,
  type BalanceDiscrepancy,
  type ReconciliationReport
} from "./reconciliation.ts";
export { reverseTransaction } from "./reversals.ts";

export const LedgerService = {
  createLedgerAccount,
  getLedgerAccountBalance,
  ensureSystemAccounts,
  listAccountEntries,
  postTransaction,
  reverseTransaction,
  reconcileLedger
};
