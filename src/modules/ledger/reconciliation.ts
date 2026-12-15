import { sql } from "drizzle-orm";
import { recordReconciliationDiscrepancy } from "../../config/metrics.ts";
import type { AppDatabase } from "../../db/client.ts";
import { entries, ledgerAccounts } from "./schema.ts";
import type { EntryDirection } from "./validation.ts";

export type LedgerAccountType = typeof ledgerAccounts.$inferSelect.accountType;

export interface AccountSnapshot {
  id: string;
  name: string;
  accountType: LedgerAccountType;
  balance: number;
}

export interface EntryAggregate {
  accountId: string;
  direction: EntryDirection;
  totalAmount: number;
}

export interface BalanceDiscrepancy {
  accountId: string;
  name: string;
  accountType: LedgerAccountType;
  materializedBalance: number;
  computedBalance: number;
  difference: number;
}

export interface ReconciliationReport {
  isBalanced: boolean;
  totalDebits: number;
  totalCredits: number;
  accountCount: number;
  discrepancies: BalanceDiscrepancy[];
}

function computeNormalBalance(
  accountType: LedgerAccountType,
  debits: number,
  credits: number,
): number {
  const isDebitNormal = accountType === "asset" || accountType === "expense";
  return isDebitNormal ? debits - credits : credits - debits;
}

/**
 * Computes the global trial balance and compares every ledger account's materialized
 * balance against its entry-derived normal balance.
 */
export function computeReconciliationReport(
  accounts: AccountSnapshot[],
  aggregates: EntryAggregate[],
): ReconciliationReport {
  let totalDebits = 0;
  let totalCredits = 0;
  const sumsByAccountId = new Map<
    string,
    { debits: number; credits: number }
  >();

  for (const agg of aggregates) {
    const current = sumsByAccountId.get(agg.accountId) ?? {
      debits: 0,
      credits: 0,
    };
    if (agg.direction === "debit") {
      current.debits += agg.totalAmount;
      totalDebits += agg.totalAmount;
    } else {
      current.credits += agg.totalAmount;
      totalCredits += agg.totalAmount;
    }
    sumsByAccountId.set(agg.accountId, current);
  }

  const discrepancies: BalanceDiscrepancy[] = [];
  for (const account of accounts) {
    const sums = sumsByAccountId.get(account.id) ?? { debits: 0, credits: 0 };
    const computedBalance = computeNormalBalance(
      account.accountType,
      sums.debits,
      sums.credits,
    );
    if (account.balance !== computedBalance) {
      discrepancies.push({
        accountId: account.id,
        name: account.name,
        accountType: account.accountType,
        materializedBalance: account.balance,
        computedBalance,
        difference: account.balance - computedBalance,
      });
    }
  }

  return {
    isBalanced: totalDebits === totalCredits,
    totalDebits,
    totalCredits,
    accountCount: accounts.length,
    discrepancies,
  };
}

/**
 * Runs global trial-balance and account-level reconciliation inside a REPEATABLE READ snapshot.
 */
export async function reconcileLedger(
  db: AppDatabase,
): Promise<ReconciliationReport> {
  return db.transaction(
    async (tx) => {
      const accounts = await tx
        .select({
          id: ledgerAccounts.id,
          name: ledgerAccounts.name,
          accountType: ledgerAccounts.accountType,
          balance: ledgerAccounts.balance,
        })
        .from(ledgerAccounts);

      const aggregates = await tx
        .select({
          accountId: entries.accountId,
          direction: entries.direction,
          totalAmount: sql<number>`COALESCE(SUM(${entries.amount}), 0)::bigint`,
        })
        .from(entries)
        .groupBy(entries.accountId, entries.direction);

      const report = computeReconciliationReport(
        accounts,
        aggregates.map((agg) => ({
          accountId: agg.accountId,
          direction: agg.direction,
          totalAmount: Number(agg.totalAmount),
        })),
      );

      if (!report.isBalanced || report.discrepancies.length > 0) {
        recordReconciliationDiscrepancy();
      }

      return report;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
