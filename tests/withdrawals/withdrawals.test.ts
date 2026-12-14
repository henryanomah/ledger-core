import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { parseEnv } from "../../src/config/env.ts";
import { createLogger } from "../../src/config/logger.ts";
import type { DatabaseClient } from "../../src/db/client.ts";
import { user } from "../../src/db/schema/index.ts";
import { createAuth } from "../../src/modules/auth/auth.ts";
import { createAuthMiddleware } from "../../src/modules/auth/middleware.ts";
import { SimulatedDepositProvider } from "../../src/modules/deposits/provider.ts";
import { ensureSystemAccounts } from "../../src/modules/ledger/service.ts";
import { provisionUserWallet } from "../../src/modules/wallets/service.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Withdrawals with Pending Holds & Settlement/Failure State Guards", () => {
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

  async function createFundedUser(email: string, initialCents: number) {
    const signUpRes = await request(app).post("/api/auth/sign-up/email").send({
      name: email.split("@")[0],
      email,
      password: "Password123!"
    });
    expect(signUpRes.status).toBe(200);
    const token = signUpRes.body.token as string;
    const userId = signUpRes.body.user.id as string;

    const walletRes = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);
    expect(walletRes.status).toBe(200);
    const walletId = walletRes.body.walletId as string;

    if (initialCents > 0) {
      const depRes = await request(app)
        .post("/api/v1/deposits")
        .set("Authorization", `Bearer ${token}`)
        .set("Idempotency-Key", `seed-${email}-${initialCents}`)
        .send({ amountCents: initialCents });
      expect(depRes.status).toBe(201);

      const settleRes = await request(app)
        .post(`/api/v1/deposits/${depRes.body.depositId}/simulate-settle`)
        .set("Authorization", `Bearer ${token}`);
      expect(settleRes.status).toBe(200);
    }

    return { token, userId, walletId };
  }

  it("places a pending hold on withdrawal, blocks double-spend of held funds, and enforces ownership", async () => {
    const alice = await createFundedUser("alice-wd@example.com", 10000);
    const bob = await createFundedUser("bob-wd@example.com", 0);

    const missingKey = await request(app)
      .post("/api/v1/withdrawals")
      .set("Authorization", `Bearer ${alice.token}`)
      .send({ amountCents: 6000 });
    expect(missingKey.status).toBe(400);

    const overdraft = await request(app)
      .post("/api/v1/withdrawals")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "wd-overdraft")
      .send({ amountCents: 15000 });
    expect(overdraft.status).toBe(422);

    const withdrawRes = await request(app)
      .post("/api/v1/withdrawals")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "wd-1")
      .send({ amountCents: 7000 });

    expect(withdrawRes.status).toBe(201);
    expect(withdrawRes.body).toMatchObject({
      withdrawalId: expect.any(String),
      walletId: alice.walletId,
      amountCents: 7000,
      currency: "USD",
      status: "pending",
      holdTransactionId: expect.any(String),
      settlementTransactionId: null,
      failureReason: null
    });

    const walletAfterHold = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(walletAfterHold.body.availableBalance).toBe(3000);

    const { pendingWithdrawals } = await ensureSystemAccounts(testClient.db);
    expect(pendingWithdrawals.balance).toBe(7000);

    const transferWithHeldFunds = await request(app)
      .post("/api/v1/transfers")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "xfer-held")
      .send({ toWalletId: bob.walletId, amountCents: 4000 });
    expect(transferWithHeldFunds.status).toBe(422);

    const secondWithdrawal = await request(app)
      .post("/api/v1/withdrawals")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "wd-2")
      .send({ amountCents: 4000 });
    expect(secondWithdrawal.status).toBe(422);

    const withdrawalId = withdrawRes.body.withdrawalId as string;
    const ownerGet = await request(app)
      .get(`/api/v1/withdrawals/${withdrawalId}`)
      .set("Authorization", `Bearer ${alice.token}`);
    expect(ownerGet.status).toBe(200);
    expect(ownerGet.body.withdrawalId).toBe(withdrawalId);

    const otherGet = await request(app)
      .get(`/api/v1/withdrawals/${withdrawalId}`)
      .set("Authorization", `Bearer ${bob.token}`);
    expect(otherGet.status).toBe(403);

    const unknownGet = await request(app)
      .get("/api/v1/withdrawals/00000000-0000-4000-8000-000000000000")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(unknownGet.status).toBe(404);
  });

  it("enforces admin RBAC, settles pending withdrawals, and rejects duplicate transitions", async () => {
    const alice = await createFundedUser("alice-settle@example.com", 10000);
    const admin = await createFundedUser("admin-settle@example.com", 0);
    await testClient.db.update(user).set({ role: "admin" }).where(eq(user.id, admin.userId));

    const wdRes = await request(app)
      .post("/api/v1/withdrawals")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "wd-settle-1")
      .send({ amountCents: 6000 });
    expect(wdRes.status).toBe(201);
    const withdrawalId = wdRes.body.withdrawalId as string;

    const nonAdminRes = await request(app)
      .post(`/api/v1/admin/withdrawals/${withdrawalId}/settle`)
      .set("Authorization", `Bearer ${alice.token}`);
    expect(nonAdminRes.status).toBe(403);

    const settleRes = await request(app)
      .post(`/api/v1/admin/withdrawals/${withdrawalId}/settle`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(settleRes.status).toBe(200);
    expect(settleRes.body).toMatchObject({
      withdrawalId,
      status: "settled",
      settlementTransactionId: expect.any(String)
    });

    const { platformCash, pendingWithdrawals } = await ensureSystemAccounts(testClient.db);
    expect(pendingWithdrawals.balance).toBe(0);
    expect(platformCash.balance).toBe(4000);

    const dupSettle = await request(app)
      .post(`/api/v1/admin/withdrawals/${withdrawalId}/settle`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(dupSettle.status).toBe(409);

    const failAfterSettle = await request(app)
      .post(`/api/v1/admin/withdrawals/${withdrawalId}/fail`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Too late" });
    expect(failAfterSettle.status).toBe(409);
  });

  it("fails pending withdrawals, releases held funds back to wallet, and guards state", async () => {
    const alice = await createFundedUser("alice-fail@example.com", 10000);
    const admin = await createFundedUser("admin-fail@example.com", 0);
    await testClient.db.update(user).set({ role: "admin" }).where(eq(user.id, admin.userId));

    const wdRes = await request(app)
      .post("/api/v1/withdrawals")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "wd-fail-1")
      .send({ amountCents: 6000 });
    expect(wdRes.status).toBe(201);
    const withdrawalId = wdRes.body.withdrawalId as string;

    const failRes = await request(app)
      .post(`/api/v1/admin/withdrawals/${withdrawalId}/fail`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Bank rejected routing number" });
    expect(failRes.status).toBe(200);
    expect(failRes.body).toMatchObject({
      withdrawalId,
      status: "failed",
      failureReason: "Bank rejected routing number",
      settlementTransactionId: expect.any(String)
    });

    const walletAfterRelease = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(walletAfterRelease.body.availableBalance).toBe(10000);

    const { pendingWithdrawals } = await ensureSystemAccounts(testClient.db);
    expect(pendingWithdrawals.balance).toBe(0);

    const settleAfterFail = await request(app)
      .post(`/api/v1/admin/withdrawals/${withdrawalId}/settle`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(settleAfterFail.status).toBe(409);
  });
});
