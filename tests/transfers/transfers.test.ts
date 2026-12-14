import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { parseEnv } from "../../src/config/env.ts";
import { createLogger } from "../../src/config/logger.ts";
import type { DatabaseClient } from "../../src/db/client.ts";
import { createAuth } from "../../src/modules/auth/auth.ts";
import { createAuthMiddleware } from "../../src/modules/auth/middleware.ts";
import { SimulatedDepositProvider } from "../../src/modules/deposits/provider.ts";
import { ensureSystemAccounts } from "../../src/modules/ledger/service.ts";
import { provisionUserWallet } from "../../src/modules/wallets/service.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Peer-to-Peer Transfers & Concurrency Safety", () => {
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

    return { token, walletId };
  }

  it("validates Idempotency-Key, rejects self-transfers, unknown recipients, and insufficient balance", async () => {
    const alice = await createFundedUser("alice-xfer@example.com", 5000);
    const bob = await createFundedUser("bob-xfer@example.com", 0);

    const missingKey = await request(app)
      .post("/api/v1/transfers")
      .set("Authorization", `Bearer ${alice.token}`)
      .send({ toWalletId: bob.walletId, amountCents: 1000 });
    expect(missingKey.status).toBe(400);

    const selfTransfer = await request(app)
      .post("/api/v1/transfers")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "xfer-self")
      .send({ toWalletId: alice.walletId, amountCents: 1000 });
    expect(selfTransfer.status).toBe(400);

    const unknownRecipient = await request(app)
      .post("/api/v1/transfers")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "xfer-unknown")
      .send({ toWalletId: "00000000-0000-4000-8000-000000000000", amountCents: 1000 });
    expect(unknownRecipient.status).toBe(404);

    const overdraft = await request(app)
      .post("/api/v1/transfers")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "xfer-overdraft")
      .send({ toWalletId: bob.walletId, amountCents: 6000 });
    expect(overdraft.status).toBe(422);

    const aliceWalletAfter = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(aliceWalletAfter.body.availableBalance).toBe(5000);
  });

  it("transfers funds atomically between wallets and replays identical retries", async () => {
    const alice = await createFundedUser("alice-ok@example.com", 10000);
    const bob = await createFundedUser("bob-ok@example.com", 1000);

    const transferRes = await request(app)
      .post("/api/v1/transfers")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "xfer-ok-1")
      .send({ toWalletId: bob.walletId, amountCents: 3500 });

    expect(transferRes.status).toBe(201);
    expect(transferRes.body).toMatchObject({
      transferId: expect.any(String),
      fromWalletId: alice.walletId,
      toWalletId: bob.walletId,
      amountCents: 3500,
      currency: "USD",
      journalTransactionId: expect.any(String)
    });

    const retryRes = await request(app)
      .post("/api/v1/transfers")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "xfer-ok-1")
      .send({ toWalletId: bob.walletId, amountCents: 3500 });
    expect(retryRes.status).toBe(201);
    expect(retryRes.body).toEqual(transferRes.body);

    const aliceWallet = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${alice.token}`);
    const bobWallet = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${bob.token}`);
    expect(aliceWallet.body.availableBalance).toBe(6500);
    expect(bobWallet.body.availableBalance).toBe(4500);
  });

  it("prevents double-spend on concurrent parallel transfers from the same wallet", async () => {
    const alice = await createFundedUser("alice-race@example.com", 10000);
    const bob = await createFundedUser("bob-race@example.com", 0);

    const [res1, res2] = await Promise.all([
      request(app)
        .post("/api/v1/transfers")
        .set("Authorization", `Bearer ${alice.token}`)
        .set("Idempotency-Key", "race-1")
        .send({ toWalletId: bob.walletId, amountCents: 8000 }),
      request(app)
        .post("/api/v1/transfers")
        .set("Authorization", `Bearer ${alice.token}`)
        .set("Idempotency-Key", "race-2")
        .send({ toWalletId: bob.walletId, amountCents: 8000 })
    ]);

    expect([res1.status, res2.status].sort((a, b) => a - b)).toEqual([201, 422]);

    const aliceWallet = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${alice.token}`);
    const bobWallet = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${bob.token}`);
    expect(aliceWallet.body.availableBalance).toBe(2000);
    expect(bobWallet.body.availableBalance).toBe(8000);
  });

  it("completes simultaneous opposing transfers (A -> B and B -> A) without deadlocks", async () => {
    const alice = await createFundedUser("alice-opp@example.com", 10000);
    const bob = await createFundedUser("bob-opp@example.com", 10000);

    const [resAtoB, resBtoA] = await Promise.all([
      request(app)
        .post("/api/v1/transfers")
        .set("Authorization", `Bearer ${alice.token}`)
        .set("Idempotency-Key", "opp-a-b")
        .send({ toWalletId: bob.walletId, amountCents: 3000 }),
      request(app)
        .post("/api/v1/transfers")
        .set("Authorization", `Bearer ${bob.token}`)
        .set("Idempotency-Key", "opp-b-a")
        .send({ toWalletId: alice.walletId, amountCents: 1000 })
    ]);

    expect(resAtoB.status).toBe(201);
    expect(resBtoA.status).toBe(201);

    const aliceWallet = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${alice.token}`);
    const bobWallet = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${bob.token}`);
    expect(aliceWallet.body.availableBalance).toBe(8000);
    expect(bobWallet.body.availableBalance).toBe(12000);
  });
});
