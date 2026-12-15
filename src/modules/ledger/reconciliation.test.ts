import { describe, expect, it } from "vitest";
import { computeReconciliationReport } from "./reconciliation.ts";

describe("computeReconciliationReport", () => {
  it("reports balanced trial balance and zero discrepancies when materialized balances match entries", () => {
    const report = computeReconciliationReport(
      [
        {
          id: "cash",
          name: "platform_cash:USD",
          accountType: "asset",
          balance: 5000,
        },
        {
          id: "alice",
          name: "user:alice:USD",
          accountType: "liability",
          balance: 3000,
        },
        {
          id: "pending",
          name: "pending_withdrawals:USD",
          accountType: "liability",
          balance: 2000,
        },
      ],
      [
        { accountId: "cash", direction: "debit", totalAmount: 5000 },
        { accountId: "alice", direction: "credit", totalAmount: 5000 },
        { accountId: "alice", direction: "debit", totalAmount: 2000 },
        { accountId: "pending", direction: "credit", totalAmount: 2000 },
      ],
    );

    expect(report).toEqual({
      isBalanced: true,
      totalDebits: 7000,
      totalCredits: 7000,
      accountCount: 3,
      discrepancies: [],
    });
  });

  it("detects trial-balance imbalance and materialized balance discrepancies", () => {
    const report = computeReconciliationReport(
      [
        {
          id: "cash",
          name: "platform_cash:USD",
          accountType: "asset",
          balance: 5000,
        },
        {
          id: "alice",
          name: "user:alice:USD",
          accountType: "liability",
          balance: 9999,
        },
      ],
      [
        { accountId: "cash", direction: "debit", totalAmount: 5000 },
        { accountId: "alice", direction: "credit", totalAmount: 4000 },
      ],
    );

    expect(report.isBalanced).toBe(false);
    expect(report.totalDebits).toBe(5000);
    expect(report.totalCredits).toBe(4000);
    expect(report.discrepancies).toEqual([
      {
        accountId: "alice",
        name: "user:alice:USD",
        accountType: "liability",
        materializedBalance: 9999,
        computedBalance: 4000,
        difference: 5999,
      },
    ]);
  });
});
