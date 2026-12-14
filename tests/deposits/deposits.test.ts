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

describe("Deposits lifecycle & ownership", () => {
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

  async function signUp(email: string): Promise<string> {
    const res = await request(app).post("/api/auth/sign-up/email").send({
      name: "Deposit User",
      email,
      password: "Password123!"
    });
    expect(res.status).toBe(200);
    return res.body.token as string;
  }

  it("validates amountCents and Idempotency-Key, creates a pending deposit, and replays retries", async () => {
    const token = await signUp("alice-dep@example.com");

    const missingKeyRes = await request(app)
      .post("/api/v1/deposits")
      .set("Authorization", `Bearer ${token}`)
      .send({ amountCents: 2500 });
    expect(missingKeyRes.status).toBe(400);

    const invalidAmountRes = await request(app)
      .post("/api/v1/deposits")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "dep-bad-1")
      .send({ amountCents: 0 });
    expect(invalidAmountRes.status).toBe(400);

    const createRes = await request(app)
      .post("/api/v1/deposits")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "dep-ok-1")
      .send({ amountCents: 2500 });

    expect(createRes.status).toBe(201);
    expect(createRes.body).toMatchObject({
      depositId: expect.any(String),
      walletId: expect.any(String),
      amountCents: 2500,
      currency: "USD",
      status: "pending",
      provider: "simulated",
      providerReference: expect.stringMatching(/^sim_dep_/)
    });

    const retryRes = await request(app)
      .post("/api/v1/deposits")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "dep-ok-1")
      .send({ amountCents: 2500 });

    expect(retryRes.status).toBe(201);
    expect(retryRes.body).toEqual(createRes.body);
  });

  it("enforces wallet ownership on GET /api/v1/deposits/:id", async () => {
    const aliceToken = await signUp("alice-own@example.com");
    const bobToken = await signUp("bob-own@example.com");

    const createRes = await request(app)
      .post("/api/v1/deposits")
      .set("Authorization", `Bearer ${aliceToken}`)
      .set("Idempotency-Key", "dep-own-1")
      .send({ amountCents: 1500 });
    expect(createRes.status).toBe(201);
    const depositId = createRes.body.depositId as string;

    const ownerRes = await request(app)
      .get(`/api/v1/deposits/${depositId}`)
      .set("Authorization", `Bearer ${aliceToken}`);
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.depositId).toBe(depositId);

    const otherUserRes = await request(app)
      .get(`/api/v1/deposits/${depositId}`)
      .set("Authorization", `Bearer ${bobToken}`);
    expect(otherUserRes.status).toBe(403);

    const unknownRes = await request(app)
      .get("/api/v1/deposits/00000000-0000-4000-8000-000000000000")
      .set("Authorization", `Bearer ${aliceToken}`);
    expect(unknownRes.status).toBe(404);
  });

  it("settles a pending deposit into the wallet and rejects duplicate settlement", async () => {
    const token = await signUp("settle@example.com");

    const createRes = await request(app)
      .post("/api/v1/deposits")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "dep-settle-1")
      .send({ amountCents: 4200 });
    expect(createRes.status).toBe(201);
    const depositId = createRes.body.depositId as string;

    const settleRes = await request(app)
      .post(`/api/v1/deposits/${depositId}/simulate-settle`)
      .set("Authorization", `Bearer ${token}`);
    expect(settleRes.status).toBe(200);
    expect(settleRes.body).toMatchObject({
      depositId,
      status: "succeeded",
      journalTransactionId: expect.any(String)
    });

    const walletRes = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);
    expect(walletRes.status).toBe(200);
    expect(walletRes.body.availableBalance).toBe(4200);

    const { platformCash } = await ensureSystemAccounts(testClient.db);
    expect(platformCash.balance).toBe(4200);

    const duplicateSettleRes = await request(app)
      .post(`/api/v1/deposits/${depositId}/simulate-settle`)
      .set("Authorization", `Bearer ${token}`);
    expect(duplicateSettleRes.status).toBe(409);

    const walletAfterDuplicate = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);
    expect(walletAfterDuplicate.body.availableBalance).toBe(4200);
  });

  it("fails a pending deposit with zero ledger entries and blocks subsequent settlement", async () => {
    const token = await signUp("fail@example.com");

    const createRes = await request(app)
      .post("/api/v1/deposits")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "dep-fail-1")
      .send({ amountCents: 3000 });
    expect(createRes.status).toBe(201);
    const depositId = createRes.body.depositId as string;

    const failRes = await request(app)
      .post(`/api/v1/deposits/${depositId}/simulate-fail`)
      .set("Authorization", `Bearer ${token}`)
      .send({ reason: "Card declined" });
    expect(failRes.status).toBe(200);
    expect(failRes.body).toMatchObject({
      depositId,
      status: "failed",
      failureReason: "Card declined",
      journalTransactionId: null
    });

    const walletRes = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);
    expect(walletRes.body.availableBalance).toBe(0);

    const settleAfterFailRes = await request(app)
      .post(`/api/v1/deposits/${depositId}/simulate-settle`)
      .set("Authorization", `Bearer ${token}`);
    expect(settleAfterFailRes.status).toBe(409);
  });
});
