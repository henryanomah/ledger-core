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

describe("Cursor-Paginated Wallet Transaction History", () => {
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

  async function signUpAndGetWallet(email: string) {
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
    return { token, walletId: walletRes.body.walletId as string };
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
  }

  it("rejects unauthenticated requests with 401 and invalid queries with 400", async () => {
    const unauth = await request(app).get("/api/v1/wallet/transactions");
    expect(unauth.status).toBe(401);

    const alice = await signUpAndGetWallet("alice-hist-400@example.com");
    const badCursor = await request(app)
      .get("/api/v1/wallet/transactions?cursor=bad-cursor")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(badCursor.status).toBe(400);

    const badLimit = await request(app)
      .get("/api/v1/wallet/transactions?limit=500")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(badLimit.status).toBe(400);
  });

  it("returns entries scoped strictly to the authenticated user's wallet ordered newest-first", async () => {
    const alice = await signUpAndGetWallet("alice-hist@example.com");
    const bob = await signUpAndGetWallet("bob-hist@example.com");

    await depositAndSettle(alice.token, "dep-a-1", 5000);
    await depositAndSettle(bob.token, "dep-b-1", 9900);

    const xferRes = await request(app)
      .post("/api/v1/transfers")
      .set("Authorization", `Bearer ${alice.token}`)
      .set("Idempotency-Key", "xfer-a-b")
      .send({ toWalletId: bob.walletId, amountCents: 1500 });
    expect(xferRes.status).toBe(201);

    const aliceHistory = await request(app)
      .get("/api/v1/wallet/transactions")
      .set("Authorization", `Bearer ${alice.token}`);

    expect(aliceHistory.status).toBe(200);
    expect(aliceHistory.body.nextCursor).toBeNull();
    expect(aliceHistory.body.items).toHaveLength(2);
    expect(aliceHistory.body.items[0]).toMatchObject({
      id: expect.any(String),
      transactionId: expect.any(String),
      transactionType: "TRANSFER",
      direction: "debit",
      amountCents: 1500,
      currency: "USD",
      description: expect.any(String),
      createdAt: expect.any(String)
    });
    expect(aliceHistory.body.items[1]).toMatchObject({
      transactionType: "DEPOSIT",
      direction: "credit",
      amountCents: 5000,
      currency: "USD"
    });
  });

  it(
    "maintains stable page 2 results when new transactions are inserted after page 1",
    async () => {
      const alice = await signUpAndGetWallet("alice-page@example.com");

      await depositAndSettle(alice.token, "dep-p-1", 100);
      await depositAndSettle(alice.token, "dep-p-2", 200);
      await depositAndSettle(alice.token, "dep-p-3", 300);
      await depositAndSettle(alice.token, "dep-p-4", 400);

      const page1 = await request(app)
        .get("/api/v1/wallet/transactions?limit=2")
        .set("Authorization", `Bearer ${alice.token}`);

      expect(page1.status).toBe(200);
      expect(page1.body.items.map((i: { amountCents: number }) => i.amountCents)).toEqual([400, 300]);
      expect(page1.body.nextCursor).toEqual(expect.any(String));

      // Insert a new transaction between page 1 and page 2 fetches
      await depositAndSettle(alice.token, "dep-p-5", 500);

      const page2 = await request(app)
        .get(`/api/v1/wallet/transactions?limit=2&cursor=${page1.body.nextCursor as string}`)
        .set("Authorization", `Bearer ${alice.token}`);

      expect(page2.status).toBe(200);
      expect(page2.body.items.map((i: { amountCents: number }) => i.amountCents)).toEqual([200, 100]);
      expect(page2.body.nextCursor).toBeNull();
    },
    15_000
  );
});
