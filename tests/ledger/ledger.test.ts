import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseClient } from "../../src/db/client.ts";
import { entries, journalTransactions } from "../../src/db/schema/index.ts";
import {
  InsufficientBalanceError,
  createLedgerAccount,
  ensureSystemAccounts,
  getLedgerAccountBalance,
  postTransaction
} from "../../src/modules/ledger/service.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Ledger Core & Seeded System Accounts", () => {
  let testClient: DatabaseClient;

  beforeAll(async () => {
    testClient = await setupTestDb();
  });

  beforeEach(async () => {
    await cleanTestDatabase(testClient.db);
  });

  afterAll(async () => {
    await cleanTestDatabase(testClient.db);
    await testClient.close();
  });

  it("idempotently seeds platform_cash:USD and pending_withdrawals:USD system accounts", async () => {
    const first = await ensureSystemAccounts(testClient.db);
    expect(first.platformCash).toMatchObject({
      name: "platform_cash:USD",
      accountType: "asset",
      currency: "USD",
      allowNegative: false,
      balance: 0
    });
    expect(first.pendingWithdrawals).toMatchObject({
      name: "pending_withdrawals:USD",
      accountType: "liability",
      currency: "USD",
      allowNegative: false,
      balance: 0
    });

    const second = await ensureSystemAccounts(testClient.db);
    expect(second.platformCash.id).toBe(first.platformCash.id);
    expect(second.pendingWithdrawals.id).toBe(first.pendingWithdrawals.id);
  });

  it("atomically posts journal transaction, entries, and updates materialized balances", async () => {
    const { platformCash } = await ensureSystemAccounts(testClient.db);
    const walletLedgerAccount = await createLedgerAccount(testClient.db, {
      name: "user:alice:USD",
      accountType: "liability",
      currency: "USD",
      allowNegative: false
    });

    const result = await postTransaction(testClient.db, {
      referenceId: "deposit-1",
      description: "Initial deposit",
      entries: [
        { accountId: platformCash.id, direction: "debit", amount: 5000, currency: "USD" },
        { accountId: walletLedgerAccount.id, direction: "credit", amount: 5000, currency: "USD" }
      ]
    });

    expect(result.transaction.referenceId).toBe("deposit-1");
    expect(result.entries).toHaveLength(2);
    expect(await getLedgerAccountBalance(testClient.db, platformCash.id)).toBe(5000);
    expect(await getLedgerAccountBalance(testClient.db, walletLedgerAccount.id)).toBe(5000);
  });

  it("rejects debiting allow_negative = false below zero and rolls back the transaction", async () => {
    const { platformCash } = await ensureSystemAccounts(testClient.db);
    const walletLedgerAccount = await createLedgerAccount(testClient.db, {
      name: "user:bob:USD",
      accountType: "liability",
      currency: "USD",
      allowNegative: false
    });

    await postTransaction(testClient.db, {
      referenceId: "deposit-bob-1",
      entries: [
        { accountId: platformCash.id, direction: "debit", amount: 5000, currency: "USD" },
        { accountId: walletLedgerAccount.id, direction: "credit", amount: 5000, currency: "USD" }
      ]
    });

    await expect(
      postTransaction(testClient.db, {
        referenceId: "overdraft-bob-1",
        entries: [
          { accountId: walletLedgerAccount.id, direction: "debit", amount: 6000, currency: "USD" },
          { accountId: platformCash.id, direction: "credit", amount: 6000, currency: "USD" }
        ]
      })
    ).rejects.toThrow(InsufficientBalanceError);

    expect(await getLedgerAccountBalance(testClient.db, walletLedgerAccount.id)).toBe(5000);
    expect(await getLedgerAccountBalance(testClient.db, platformCash.id)).toBe(5000);

    const txRows = await testClient.db
      .select()
      .from(journalTransactions)
      .where(eq(journalTransactions.referenceId, "overdraft-bob-1"));
    expect(txRows).toHaveLength(0);
  });

  it("handles concurrent opposing transfers without deadlock via ascending lock order", async () => {
    const { platformCash } = await ensureSystemAccounts(testClient.db);
    const alice = await createLedgerAccount(testClient.db, {
      name: "user:alice-conc:USD",
      accountType: "liability"
    });
    const bob = await createLedgerAccount(testClient.db, {
      name: "user:bob-conc:USD",
      accountType: "liability"
    });

    await postTransaction(testClient.db, {
      referenceId: "fund-alice",
      entries: [
        { accountId: platformCash.id, direction: "debit", amount: 10000 },
        { accountId: alice.id, direction: "credit", amount: 10000 }
      ]
    });
    await postTransaction(testClient.db, {
      referenceId: "fund-bob",
      entries: [
        { accountId: platformCash.id, direction: "debit", amount: 10000 },
        { accountId: bob.id, direction: "credit", amount: 10000 }
      ]
    });

    await Promise.all([
      postTransaction(testClient.db, {
        referenceId: "xfer-a-to-b",
        entries: [
          { accountId: alice.id, direction: "debit", amount: 3000 },
          { accountId: bob.id, direction: "credit", amount: 3000 }
        ]
      }),
      postTransaction(testClient.db, {
        referenceId: "xfer-b-to-a",
        entries: [
          { accountId: bob.id, direction: "debit", amount: 1000 },
          { accountId: alice.id, direction: "credit", amount: 1000 }
        ]
      })
    ]);

    expect(await getLedgerAccountBalance(testClient.db, alice.id)).toBe(8000);
    expect(await getLedgerAccountBalance(testClient.db, bob.id)).toBe(12000);
  });

  it("enforces unique reference_id and CHECK (amount > 0) at the database level", async () => {
    const { platformCash } = await ensureSystemAccounts(testClient.db);
    const walletLedgerAccount = await createLedgerAccount(testClient.db, {
      name: "user:constraints:USD",
      accountType: "liability"
    });

    const first = await postTransaction(testClient.db, {
      referenceId: "unique-ref-1",
      entries: [
        { accountId: platformCash.id, direction: "debit", amount: 1000 },
        { accountId: walletLedgerAccount.id, direction: "credit", amount: 1000 }
      ]
    });

    await expect(
      postTransaction(testClient.db, {
        referenceId: "unique-ref-1",
        entries: [
          { accountId: platformCash.id, direction: "debit", amount: 1000 },
          { accountId: walletLedgerAccount.id, direction: "credit", amount: 1000 }
        ]
      })
    ).rejects.toThrow();

    await expect(
      testClient.db.insert(entries).values({
        transactionId: first.transaction.id,
        accountId: walletLedgerAccount.id,
        direction: "credit",
        amount: 0,
        currency: "USD"
      })
    ).rejects.toThrow();
  });
});
