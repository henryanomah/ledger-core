import { describe, expect, it } from "vitest";
import { buildReversalEntries, validateTransactionInput } from "./validation.ts";

describe("validateTransactionInput", () => {
  it("accepts a balanced two-entry USD transaction", () => {
    const result = validateTransactionInput({
      referenceId: "dep-1",
      entries: [
        { accountId: "acc-1", direction: "debit", amount: 1500, currency: "USD" },
        { accountId: "acc-2", direction: "credit", amount: 1500, currency: "USD" }
      ]
    });

    expect(result.currency).toBe("USD");
  });

  it("rejects empty referenceId", () => {
    expect(() =>
      validateTransactionInput({
        referenceId: "  ",
        entries: [
          { accountId: "acc-1", direction: "debit", amount: 100, currency: "USD" },
          { accountId: "acc-2", direction: "credit", amount: 100, currency: "USD" }
        ]
      })
    ).toThrow(/referenceId/);
  });

  it("rejects transactions with fewer than 2 entries", () => {
    expect(() =>
      validateTransactionInput({
        referenceId: "tx-1",
        entries: [{ accountId: "acc-1", direction: "debit", amount: 100, currency: "USD" }]
      })
    ).toThrow(/at least 2 entries/);
  });

  it("rejects non-positive or non-integer amounts", () => {
    expect(() =>
      validateTransactionInput({
        referenceId: "tx-2",
        entries: [
          { accountId: "acc-1", direction: "debit", amount: 0, currency: "USD" },
          { accountId: "acc-2", direction: "credit", amount: 0, currency: "USD" }
        ]
      })
    ).toThrow(/positive integer/);

    expect(() =>
      validateTransactionInput({
        referenceId: "tx-3",
        entries: [
          { accountId: "acc-1", direction: "debit", amount: 10.5, currency: "USD" },
          { accountId: "acc-2", direction: "credit", amount: 10.5, currency: "USD" }
        ]
      })
    ).toThrow(/positive integer/);
  });

  it("rejects mismatched currencies across entries", () => {
    expect(() =>
      validateTransactionInput({
        referenceId: "tx-4",
        entries: [
          { accountId: "acc-1", direction: "debit", amount: 100, currency: "USD" },
          { accountId: "acc-2", direction: "credit", amount: 100, currency: "EUR" }
        ]
      })
    ).toThrow(/currency/);
  });

  it("rejects unbalanced transactions where debits do not equal credits", () => {
    expect(() =>
      validateTransactionInput({
        referenceId: "tx-5",
        entries: [
          { accountId: "acc-1", direction: "debit", amount: 1000, currency: "USD" },
          { accountId: "acc-2", direction: "credit", amount: 900, currency: "USD" }
        ]
      })
    ).toThrow(/balanced/);
  });
});

describe("buildReversalEntries", () => {
  it("swaps debit and credit directions while preserving accountId, amount, and currency", () => {
    const swapped = buildReversalEntries([
      { accountId: "acc-1", direction: "debit", amount: 2500, currency: "USD" },
      { accountId: "acc-2", direction: "credit", amount: 2500, currency: "USD" }
    ]);

    expect(swapped).toEqual([
      { accountId: "acc-1", direction: "credit", amount: 2500, currency: "USD" },
      { accountId: "acc-2", direction: "debit", amount: 2500, currency: "USD" }
    ]);
  });
});
