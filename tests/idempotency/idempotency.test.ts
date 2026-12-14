import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { parseEnv } from "../../src/config/env.ts";
import { createLogger } from "../../src/config/logger.ts";
import type { DatabaseClient } from "../../src/db/client.ts";
import { idempotencyKeys, ledgerAccounts } from "../../src/db/schema/index.ts";
import { createAuth } from "../../src/modules/auth/auth.ts";
import { createAuthMiddleware } from "../../src/modules/auth/middleware.ts";
import { hashRequestPayload } from "../../src/modules/idempotency/hash.ts";
import { createIdempotentHandler } from "../../src/modules/idempotency/middleware.ts";
import { createLedgerAccount } from "../../src/modules/ledger/service.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Idempotency middleware, replay, concurrency & crash recovery", () => {
  let testClient: DatabaseClient;
  let app: ReturnType<typeof createApp>;
  let executionCount = 0;
  let shouldCrashOnce = false;
  let slowEntered: (() => void) | null = null;
  let slowRelease: (() => void) | null = null;

  beforeAll(async () => {
    testClient = await setupTestDb();
    const config = parseEnv(process.env);
    const auth = createAuth({
      db: testClient.db,
      secret: config.betterAuthSecret,
      baseURL: config.betterAuthUrl,
      onUserCreated: async () => {}
    });
    const authMiddleware = createAuthMiddleware(auth);
    app = createApp({
      db: testClient.db,
      logger: createLogger("silent"),
      auth,
      authMiddleware
    });

    app.post(
      "/api/v1/test-ops",
      authMiddleware.requireAuth,
      createIdempotentHandler(
        { db: testClient.db, endpoint: "POST /api/v1/test-ops" },
        async ({ req, user, tx }) => {
          executionCount++;
          const account = await createLedgerAccount(tx, {
            name: `op:${user.id}:${executionCount}`,
            accountType: "asset"
          });
          return {
            status: 201,
            body: {
              accountId: account.id,
              amount: req.body.amount,
              executionCount
            }
          };
        }
      )
    );

    app.post(
      "/api/v1/test-slow",
      authMiddleware.requireAuth,
      createIdempotentHandler(
        { db: testClient.db, endpoint: "POST /api/v1/test-slow" },
        async ({ req }) => {
          executionCount++;
          slowEntered?.();
          await new Promise<void>((resolve) => {
            slowRelease = resolve;
          });
          return {
            status: 201,
            body: { amount: req.body.amount, executionCount }
          };
        }
      )
    );

    app.post(
      "/api/v1/test-crash",
      authMiddleware.requireAuth,
      createIdempotentHandler(
        { db: testClient.db, endpoint: "POST /api/v1/test-crash" },
        async ({ req, tx }) => {
          executionCount++;
          const account = await createLedgerAccount(tx, {
            name: `crash-probe-${executionCount}`,
            accountType: "asset"
          });
          if (shouldCrashOnce) {
            shouldCrashOnce = false;
            throw new Error("Simulated mid-transaction crash");
          }
          return {
            status: 201,
            body: { accountId: account.id, amount: req.body.amount }
          };
        }
      )
    );
  });

  beforeEach(async () => {
    executionCount = 0;
    shouldCrashOnce = false;
    slowEntered = null;
    slowRelease = null;
    await cleanTestDatabase(testClient.db);
  });

  afterAll(async () => {
    await cleanTestDatabase(testClient.db);
    await testClient.close();
  });

  async function signUpUser(email: string): Promise<{ token: string; userId: string }> {
    const res = await request(app).post("/api/auth/sign-up/email").send({
      name: "Test User",
      email,
      password: "Password123!"
    });
    expect(res.status).toBe(200);
    return {
      token: res.body.token as string,
      userId: res.body.user.id as string
    };
  }

  it("rejects missing Idempotency-Key header with 400 Bad Request", async () => {
    const { token } = await signUpUser("missing-key@example.com");

    const res = await request(app)
      .post("/api/v1/test-ops")
      .set("Authorization", `Bearer ${token}`)
      .send({ amount: 500 });

    expect(res.status).toBe(400);
    expect(executionCount).toBe(0);
  });

  it("replays stored response on identical retry without re-executing, and rejects payload mismatch with 422", async () => {
    const { token } = await signUpUser("replay@example.com");

    const firstRes = await request(app)
      .post("/api/v1/test-ops")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "key-1")
      .send({ amount: 500, currency: "USD" });

    expect(firstRes.status).toBe(201);
    expect(firstRes.body.executionCount).toBe(1);

    const retryRes = await request(app)
      .post("/api/v1/test-ops")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "key-1")
      .send({ currency: "USD", amount: 500 });

    expect(retryRes.status).toBe(201);
    expect(retryRes.body).toEqual(firstRes.body);
    expect(executionCount).toBe(1);

    const mismatchRes = await request(app)
      .post("/api/v1/test-ops")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "key-1")
      .send({ amount: 999, currency: "USD" });

    expect(mismatchRes.status).toBe(422);
    expect(executionCount).toBe(1);
  });

  it("returns 409 Conflict for concurrent in-flight requests and replays after completion", async () => {
    const { token } = await signUpUser("concurrent@example.com");

    const enteredPromise = new Promise<void>((resolve) => {
      slowEntered = resolve;
    });

    const firstPromise = request(app)
      .post("/api/v1/test-slow")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "concurrent-key")
      .send({ amount: 250 })
      .then((res) => res);

    await enteredPromise;

    const concurrentRes = await request(app)
      .post("/api/v1/test-slow")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "concurrent-key")
      .send({ amount: 250 });

    expect(concurrentRes.status).toBe(409);

    slowRelease!();
    const firstRes = await firstPromise;
    expect(firstRes.status).toBe(201);
    expect(executionCount).toBe(1);

    const replayRes = await request(app)
      .post("/api/v1/test-slow")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "concurrent-key")
      .send({ amount: 250 });

    expect(replayRes.status).toBe(201);
    expect(replayRes.body).toEqual(firstRes.body);
    expect(executionCount).toBe(1);
  });

  it("rolls back financial writes on mid-flight error so subsequent retry succeeds", async () => {
    const { token } = await signUpUser("rollback@example.com");
    shouldCrashOnce = true;

    const failedRes = await request(app)
      .post("/api/v1/test-crash")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "crash-key")
      .send({ amount: 300 });

    expect(failedRes.status).toBe(500);

    const rolledBackAccounts = await testClient.db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.name, "crash-probe-1"));
    expect(rolledBackAccounts).toHaveLength(0);

    const retryRes = await request(app)
      .post("/api/v1/test-crash")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "crash-key")
      .send({ amount: 300 });

    expect(retryRes.status).toBe(201);
    const committedAccounts = await testClient.db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.name, "crash-probe-2"));
    expect(committedAccounts).toHaveLength(1);
  });

  it("reclaims a stale in_progress row past the expiration threshold so retry succeeds", async () => {
    const { token, userId } = await signUpUser("stale@example.com");
    const payload = { amount: 750 };
    const staleTimestamp = new Date(Date.now() - 60_000);

    await testClient.db.insert(idempotencyKeys).values({
      userId,
      endpoint: "POST /api/v1/test-ops",
      key: "stale-key",
      requestHash: hashRequestPayload(payload),
      status: "in_progress",
      createdAt: staleTimestamp,
      updatedAt: staleTimestamp
    });

    const retryRes = await request(app)
      .post("/api/v1/test-ops")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", "stale-key")
      .send(payload);

    expect(retryRes.status).toBe(201);
    expect(retryRes.body.amount).toBe(750);
    expect(executionCount).toBe(1);
  });
});
