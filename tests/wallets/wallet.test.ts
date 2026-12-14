import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { parseEnv } from "../../src/config/env.ts";
import { createLogger } from "../../src/config/logger.ts";
import type { DatabaseClient } from "../../src/db/client.ts";
import { ledgerAccounts, wallets } from "../../src/db/schema/index.ts";
import { createAuth } from "../../src/modules/auth/auth.ts";
import { createAuthMiddleware } from "../../src/modules/auth/middleware.ts";
import { provisionUserWallet } from "../../src/modules/wallets/service.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Auto-provisioned wallet & GET /api/v1/wallet", () => {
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
      authMiddleware
    });
  });

  beforeEach(async () => {
    await cleanTestDatabase(testClient.db);
  });

  afterAll(async () => {
    await cleanTestDatabase(testClient.db);
    await testClient.close();
  });

  it("rejects unauthenticated GET /api/v1/wallet with 401", async () => {
    const res = await request(app).get("/api/v1/wallet");
    expect(res.status).toBe(401);
  });

  it("auto-provisions a USD liability wallet on sign-up and returns it on GET /api/v1/wallet", async () => {
    const signUpRes = await request(app).post("/api/auth/sign-up/email").send({
      name: "Bob",
      email: "bob@example.com",
      password: "Password123!"
    });

    expect(signUpRes.status).toBe(200);
    const token = signUpRes.body.token as string;
    const userId = signUpRes.body.user.id as string;

    const walletRes = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);

    expect(walletRes.status).toBe(200);
    expect(walletRes.body).toEqual({
      walletId: expect.any(String),
      currency: "USD",
      status: "active",
      availableBalance: 0
    });

    const [walletRow] = await testClient.db
      .select()
      .from(wallets)
      .where(eq(wallets.userId, userId));
    expect(walletRow).toBeDefined();

    const [ledgerAccount] = await testClient.db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.id, walletRow!.ledgerAccountId));
    expect(ledgerAccount).toMatchObject({
      accountType: "liability",
      currency: "USD",
      allowNegative: false,
      balance: 0
    });

    await request(app)
      .post("/api/auth/sign-out")
      .set("Authorization", `Bearer ${token}`);

    const afterSignOutRes = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);
    expect(afterSignOutRes.status).toBe(401);
  });
});
