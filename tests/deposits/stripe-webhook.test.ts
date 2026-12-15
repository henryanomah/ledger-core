import Stripe from "stripe";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.ts";
import { parseEnv } from "../../src/config/env.ts";
import { createLogger } from "../../src/config/logger.ts";
import type { DatabaseClient } from "../../src/db/client.ts";
import { createAuth } from "../../src/modules/auth/auth.ts";
import { createAuthMiddleware } from "../../src/modules/auth/middleware.ts";
import { StripeDepositProvider } from "../../src/modules/deposits/provider.ts";
import { ensureSystemAccounts } from "../../src/modules/ledger/service.ts";
import { provisionUserWallet } from "../../src/modules/wallets/service.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

const TEST_WEBHOOK_SECRET = "whsec_test_secret_1234567890";

describe("Stripe Test Mode Deposits & Signed Webhook Deduplication", () => {
  let testClient: DatabaseClient;
  let app: ReturnType<typeof createApp>;
  const stripe = new Stripe("sk_test_mock_key");
  let nextIntentCounter = 0;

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

    const mockStripeClient = {
      paymentIntents: {
        create: vi.fn(async () => {
          nextIntentCounter++;
          return {
            id: `pi_test_${nextIntentCounter}`,
            client_secret: `pi_test_${nextIntentCounter}_secret`
          };
        })
      },
      webhooks: stripe.webhooks
    } as unknown as Stripe;

    app = createApp({
      db: testClient.db,
      logger: createLogger("silent"),
      auth,
      authMiddleware,
      depositProvider: new StripeDepositProvider(mockStripeClient),
      stripeWebhook: {
        stripe: mockStripeClient,
        webhookSecret: TEST_WEBHOOK_SECRET
      }
    });
  });

  beforeEach(async () => {
    nextIntentCounter = 0;
    await cleanTestDatabase(testClient.db);
    await ensureSystemAccounts(testClient.db);
  });

  afterAll(async () => {
    await cleanTestDatabase(testClient.db);
    await testClient.close();
  });

  async function signUpAndDeposit(email: string, amountCents: number) {
    const signUpRes = await request(app).post("/api/auth/sign-up/email").send({
      name: email.split("@")[0],
      email,
      password: "Password123!"
    });
    expect(signUpRes.status).toBe(200);
    const token = signUpRes.body.token as string;

    const depRes = await request(app)
      .post("/api/v1/deposits")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", `stripe-dep-${email}`)
      .send({ amountCents });
    expect(depRes.status).toBe(201);

    return {
      token,
      depositId: depRes.body.depositId as string,
      paymentIntentId: depRes.body.providerReference as string
    };
  }

  function signStripeEvent(eventPayload: Record<string, unknown>) {
    const rawBody = JSON.stringify(eventPayload);
    const signature = stripe.webhooks.generateTestHeaderString({
      payload: rawBody,
      secret: TEST_WEBHOOK_SECRET
    });
    return { rawBody, signature };
  }

  it("rejects missing or invalid stripe-signature with 400 Bad Request", async () => {
    const rawBody = JSON.stringify({ id: "evt_bad", type: "payment_intent.succeeded" });

    const missingSig = await request(app)
      .post("/api/v1/webhooks/stripe")
      .set("Content-Type", "application/json")
      .send(rawBody);
    expect(missingSig.status).toBe(400);

    const invalidSig = await request(app)
      .post("/api/v1/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("stripe-signature", "t=123,v1=deadbeef")
      .send(rawBody);
    expect(invalidSig.status).toBe(400);
  });

  it("deduplicates repeated deliveries of the same Stripe event_id without double-crediting", async () => {
    const { token, depositId, paymentIntentId } = await signUpAndDeposit("evt-dedup@example.com", 5000);

    const { rawBody, signature } = signStripeEvent({
      id: "evt_same_1",
      object: "event",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: paymentIntentId,
          object: "payment_intent",
          amount: 5000,
          currency: "usd"
        }
      }
    });

    const first = await request(app)
      .post("/api/v1/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(rawBody);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ received: true, duplicate: false });

    const duplicate = await request(app)
      .post("/api/v1/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(rawBody);
    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toEqual({ received: true, duplicate: true });

    const walletRes = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);
    expect(walletRes.body.availableBalance).toBe(5000);

    const depRes = await request(app)
      .get(`/api/v1/deposits/${depositId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(depRes.body.status).toBe("succeeded");
  });

  it("prevents double-crediting even when distinct Stripe event_ids target the same PaymentIntent", async () => {
    const { token, paymentIntentId } = await signUpAndDeposit("pi-guard@example.com", 7500);

    const firstEvent = signStripeEvent({
      id: "evt_pi_guard_1",
      object: "event",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: paymentIntentId,
          object: "payment_intent",
          amount: 7500,
          currency: "usd"
        }
      }
    });
    const secondEvent = signStripeEvent({
      id: "evt_pi_guard_2",
      object: "event",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: paymentIntentId,
          object: "payment_intent",
          amount: 7500,
          currency: "usd"
        }
      }
    });

    const res1 = await request(app)
      .post("/api/v1/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("stripe-signature", firstEvent.signature)
      .send(firstEvent.rawBody);
    expect(res1.status).toBe(200);

    const res2 = await request(app)
      .post("/api/v1/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("stripe-signature", secondEvent.signature)
      .send(secondEvent.rawBody);
    expect(res2.status).toBe(200);

    const walletRes = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);
    expect(walletRes.body.availableBalance).toBe(7500);
  });

  it("marks deposit failed with reason and zero ledger entries on payment_intent.payment_failed", async () => {
    const { token, depositId, paymentIntentId } = await signUpAndDeposit("pi-fail@example.com", 4000);

    const failEvent = signStripeEvent({
      id: "evt_fail_1",
      object: "event",
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: paymentIntentId,
          object: "payment_intent",
          last_payment_error: { message: "Your card has insufficient funds." }
        }
      }
    });

    const res = await request(app)
      .post("/api/v1/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("stripe-signature", failEvent.signature)
      .send(failEvent.rawBody);
    expect(res.status).toBe(200);

    const depRes = await request(app)
      .get(`/api/v1/deposits/${depositId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(depRes.body).toMatchObject({
      depositId,
      status: "failed",
      failureReason: "Your card has insufficient funds.",
      journalTransactionId: null
    });

    const walletRes = await request(app)
      .get("/api/v1/wallet")
      .set("Authorization", `Bearer ${token}`);
    expect(walletRes.body.availableBalance).toBe(0);
  });
});
