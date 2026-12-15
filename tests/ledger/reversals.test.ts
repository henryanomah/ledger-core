import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { parseEnv } from "../../src/config/env.ts";
import { createLogger } from "../../src/config/logger.ts";
import type { DatabaseClient } from "../../src/db/client.ts";
import { entries, journalTransactions, user } from "../../src/db/schema/index.ts";
import { createAuth } from "../../src/modules/auth/auth.ts";
import { createAuthMiddleware } from "../../src/modules/auth/middleware.ts";
import { SimulatedDepositProvider } from "../../src/modules/deposits/provider.ts";
import { ensureSystemAccounts } from "../../src/modules/ledger/service.ts";
import { provisionUserWallet } from "../../src/modules/wallets/service.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Admin Transaction Reversals & Insufficient-Balance Handling", () => {
  let testClient: DatabaseClient;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    testClient = await setupTestDb();
    const config = parseEnv(process.env);
    const auth = createAuth({
      db: testClient.db,
      secret: config.betterAuthSecret,
      baseURL: config.betterAuthUrl,
      onUserCreated: async (userId) => {
        await provisionUserWallet(testClient.db, userId);
      }
    });
    const authMiddleware = createAuthMiddleware(auth);
    app = createApp({
      db: testClient.db,
      logger: createLogger("silent"),
      auth,
      authMiddleware,
      depositProvider: new SimulatedDepositProvider()
    });
  });

  beforeEach(async () => {
    await cleanTestDatabase(testClient.db);
    await ensureSystemAccounts(testClient.db);
  });

  afterAll(async () => {
    await cleanTestDatabase(testClient.db);
    await testClient.close();
  });

  async function createUserWithRole(email: string, role: "user" | "admin") {
    const signUpRes = await request(app).post("/api/auth/sign-up/email").send({
      name: email.split("@")[0],
      email,
      password: "Password123!"
    });
    expect(signUpRes.status).toBe(200);
    const token = signUpRes.body.token as string;
    const userId = signUpRes.body.user.id as string;

    if (role === "admin") {
      await testClient.db.update(user).set({ role: "admin" }).where(eq(user.id, userId));
    }

    const walletRes = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);
    expect(walletRes.status).toBe(200);
    return { token, userId, walletId: walletRes.body.walletId as string };
  }

  async function depositAndSettle(token: string, key: string, amountCents: number) {
    const depRes = await request(app)
      .post("/api/v1/deposits")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", key)
      .send({ amountCents });
    expect(depRes.status).toBe(201);
    const settleRes = await request(app)
      .post(`/api/v1/deposits/${depRes.body.depositId}/simulate-settle`)
      .set("Authorization", `Bearer ${token}`);
    expect(settleRes.status).toBe(200);
    return settleRes.body.journalTransactionId as string;
  }

  it("enforces admin RBAC, posts equal-and-opposite REVERSAL, and leaves historical rows unmodified", async () => {
    const alice = await createUserWithRole("alice-rev@example.com", "user");
    const admin = await createUserWithRole("admin-rev@example.com", "admin");

    const originalTxId = await depositAndSettle(alice.token, "dep-rev-1", 5000);

    const [origTxBefore] = await testClient.db
      .select()
      .from(journalTransactions)
      .where(eq(journalTransactions.id, originalTxId));
    const origEntriesBefore = await testClient.db
      .select()
      .from(entries)
      .where(eq(entries.transactionId, originalTxId));

    const nonAdminRes = await request(app)
      .post(`/api/v1/admin/transactions/${originalTxId}/reverse`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({ reason: "Unauthorized attempt" });
    expect(nonAdminRes.status).toBe(403);

    const reverseRes = await request(app)
      .post(`/api/v1/admin/transactions/${originalTxId}/reverse`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Duplicate chargeback" });

    expect(reverseRes.status).toBe(201);
    expect(reverseRes.body).toMatchObject({
      transactionId: expect.any(String),
      reversesTransactionId: originalTxId,
      referenceId: `reversal:${originalTxId}`
    });

    const reversalEntries = await testClient.db
      .select()
      .from(entries)
      .where(eq(entries.transactionId, reverseRes.body.transactionId as string));
    expect(reversalEntries).toHaveLength(2);

    const origByAccount = new Map(origEntriesBefore.map((e) => [e.accountId, e.direction]));
    for (const revEntry of reversalEntries) {
      expect(revEntry.direction).not.toBe(origByAccount.get(revEntry.accountId));
      expect(revEntry.amount).toBe(5000);
    }

    const walletAfter = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(walletAfter.body.availableBalance).toBe(0);

    const [origTxAfter] = await testClient.db
      .select()
      .from(journalTransactions)
      .where(eq(journalTransactions.id, originalTxId));
    const origEntriesAfter = await testClient.db
      .select()
      .from(entries)
      .where(eq(entries.transactionId, originalTxId));

    expect(origTxAfter).toEqual(origTxBefore);
    expect(origEntriesAfter).toEqual(origEntriesBefore);
  });

  it("rejects duplicate reversal of the same transaction with 409 Conflict", async () => {
    const alice = await createUserWithRole("alice-dup-rev@example.com", "user");
    const admin = await createUserWithRole("admin-dup-rev@example.com", "admin");

    const txId = await depositAndSettle(alice.token, "dep-dup-rev", 3000);

    const first = await request(app)
      .post(`/api/v1/admin/transactions/${txId}/reverse`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "First reversal" });
    expect(first.status).toBe(201);

    const second = await request(app)
      .post(`/api/v1/admin/transactions/${txId}/reverse`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Second reversal" });
    expect(second.status).toBe(409);

    const walletAfter = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(walletAfter.body.availableBalance).toBe(0);
  });

  it("rejects reversal with 422 when wallet has already spent the credited funds", async () => {
    const alice = await createUserWithRole("alice-spent@example.com", "user");
    const bob = await createUserWithRole("bob-spent@example.com", "user");
    const admin = await createUserWithRole("admin-spent@example.com", "admin");

    const depositTxId = await depositAndSettle(alice.token, "dep-spent", 5000);

    const xferRes = await request(app)
      .post("/api/v1/transfers")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "xfer-spent")
      .send({ toWalletId: bob.walletId, amountCents: 3000 });
    expect(xferRes.status).toBe(201);

    const reverseRes = await request(app)
      .post(`/api/v1/admin/transactions/${depositTxId}/reverse`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Late chargeback" });
    expect(reverseRes.status).toBe(422);

    const aliceWallet = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(aliceWallet.body.availableBalance).toBe(2000);

    const reversals = await testClient.db
      .select()
      .from(journalTransactions)
      .where(eq(journalTransactions.reversesTransactionId, depositTxId));
    expect(reversals).toHaveLength(0);
  });
});
