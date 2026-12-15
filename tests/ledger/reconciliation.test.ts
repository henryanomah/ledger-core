import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { parseEnv } from "../../src/config/env.ts";
import { createLogger } from "../../src/config/logger.ts";
import type { DatabaseClient } from "../../src/db/client.ts";
import { ledgerAccounts, user } from "../../src/db/schema/index.ts";
import { createAuth } from "../../src/modules/auth/auth.ts";
import { createAuthMiddleware } from "../../src/modules/auth/middleware.ts";
import { SimulatedDepositProvider } from "../../src/modules/deposits/provider.ts";
import { ensureSystemAccounts } from "../../src/modules/ledger/service.ts";
import { provisionUserWallet } from "../../src/modules/wallets/service.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Global Trial-Balance & Account Reconciliation", () => {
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

  async function createUser(email: string, role: "user" | "admin") {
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

  it(
    "enforces admin RBAC and reports isBalanced=true with zero discrepancies after all ledger flows",
    async () => {
      const alice = await createUser("alice-rec@example.com", "user");
      const bob = await createUser("bob-rec@example.com", "user");
      const admin = await createUser("admin-rec@example.com", "admin");

      const nonAdminRes = await request(app)
        .get("/api/v1/admin/reconciliation")
        .set("Authorization", `Bearer ${alice.token}`);
      expect(nonAdminRes.status).toBe(403);

      // 1. Deposits
      await depositAndSettle(alice.token, "rec-dep-1", 10000);
      const reversibleDepositTxId = await depositAndSettle(alice.token, "rec-dep-2", 2000);

      // 2. Transfer
      const xferRes = await request(app)
        .post("/api/v1/transfers")
        .set("Authorization", `Bearer ${alice.token}`)
        .set("Idempotency-Key", "rec-xfer-1")
        .send({ toWalletId: bob.walletId, amountCents: 3000 });
      expect(xferRes.status).toBe(201);

      // 3. Withdrawal hold + settle, plus withdrawal hold + fail (release), plus active hold
      const wdSettle = await request(app)
        .post("/api/v1/withdrawals")
        .set("Authorization", `Bearer ${alice.token}`)
        .set("Idempotency-Key", "rec-wd-1")
        .send({ amountCents: 1500 });
      expect(wdSettle.status).toBe(201);
      await request(app)
        .post(`/api/v1/admin/withdrawals/${wdSettle.body.withdrawalId}/settle`)
        .set("Authorization", `Bearer ${admin.token}`);

      const wdFail = await request(app)
        .post("/api/v1/withdrawals")
        .set("Authorization", `Bearer ${bob.token}`)
        .set("Idempotency-Key", "rec-wd-2")
        .send({ amountCents: 500 });
      expect(wdFail.status).toBe(201);
      await request(app)
        .post(`/api/v1/admin/withdrawals/${wdFail.body.withdrawalId}/fail`)
        .set("Authorization", `Bearer ${admin.token}`)
        .send({ reason: "Test release" });

      const wdPending = await request(app)
        .post("/api/v1/withdrawals")
        .set("Authorization", `Bearer ${bob.token}`)
        .set("Idempotency-Key", "rec-wd-3")
        .send({ amountCents: 1000 });
      expect(wdPending.status).toBe(201);

      // 4. Reversal
      const revRes = await request(app)
        .post(`/api/v1/admin/transactions/${reversibleDepositTxId}/reverse`)
        .set("Authorization", `Bearer ${admin.token}`)
        .send({ reason: "Reconciliation test reversal" });
      expect(revRes.status).toBe(201);

      const recRes = await request(app)
        .get("/api/v1/admin/reconciliation")
        .set("Authorization", `Bearer ${admin.token}`);

      expect(recRes.status).toBe(200);
      expect(recRes.body.isBalanced).toBe(true);
      expect(recRes.body.totalDebits).toBe(recRes.body.totalCredits);
      expect(recRes.body.totalDebits).toBeGreaterThan(0);
      expect(recRes.body.discrepancies).toEqual([]);
    },
    15_000
  );

  it("detects and reports discrepancies if a ledger account materialized balance drifts", async () => {
    const alice = await createUser("alice-drift@example.com", "user");
    const admin = await createUser("admin-drift@example.com", "admin");

    await depositAndSettle(alice.token, "drift-dep-1", 4000);

    const [aliceLedger] = await testClient.db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.name, `user:${alice.userId}:USD`));

    await testClient.db
      .update(ledgerAccounts)
      .set({ balance: 9999 })
      .where(eq(ledgerAccounts.id, aliceLedger!.id));

    const recRes = await request(app)
      .get("/api/v1/admin/reconciliation")
      .set("Authorization", `Bearer ${admin.token}`);

    expect(recRes.status).toBe(200);
    expect(recRes.body.isBalanced).toBe(true);
    expect(recRes.body.discrepancies).toEqual([
      {
        accountId: aliceLedger!.id,
        name: `user:${alice.userId}:USD`,
        accountType: "liability",
        materializedBalance: 9999,
        computedBalance: 4000,
        difference: 5999
      }
    ]);
  });
});
