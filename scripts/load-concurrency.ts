import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app.ts";
import { parseEnv } from "../src/config/env.ts";
import { createLogger } from "../src/config/logger.ts";
import { createAuth } from "../src/modules/auth/auth.ts";
import { createAuthMiddleware } from "../src/modules/auth/middleware.ts";
import { user } from "../src/modules/auth/schema.ts";
import { SimulatedDepositProvider } from "../src/modules/deposits/provider.ts";
import { ensureSystemAccounts } from "../src/modules/ledger/service.ts";
import { provisionUserWallet } from "../src/modules/wallets/service.ts";
import { cleanTestDatabase, setupTestDb } from "../tests/helpers/testDb.ts";

process.env.NODE_ENV = "test";

async function jsonFetch<T = Record<string, unknown>>(
  url: string,
  init?: RequestInit
): Promise<{ status: number; body: T }> {
  const res = await fetch(url, init);
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

async function main(): Promise<void> {
  const testClient = await setupTestDb();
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

  const app = createApp({
    db: testClient.db,
    logger: createLogger("silent"),
    auth,
    authMiddleware,
    depositProvider: new SimulatedDepositProvider(),
    rateLimit: { authMax: 1000, apiMax: 10_000, windowMs: 60_000 }
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await cleanTestDatabase(testClient.db);
    await ensureSystemAccounts(testClient.db);

    const createFundedUser = async (email: string, amountCents: number) => {
      const signUp = await jsonFetch<{ token: string; user: { id: string } }>(
        `${baseUrl}/api/auth/sign-up/email`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: config.betterAuthUrl
          },
          body: JSON.stringify({ name: email.split("@")[0], email, password: "Password123!" })
        }
      );
      if (signUp.status !== 200) {
        throw new Error(`Sign-up failed for ${email}: ${signUp.status}`);
      }

      const token = signUp.body.token;
      const wallet = await jsonFetch<{ walletId: string }>(`${baseUrl}/api/v1/wallet`, {
        headers: { authorization: `Bearer ${token}` }
      });

      const deposit = await jsonFetch<{ depositId: string }>(`${baseUrl}/api/v1/deposits`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "idempotency-key": `seed-dep-${randomUUID()}`
        },
        body: JSON.stringify({ amountCents, currency: "USD" })
      });

      await jsonFetch(`${baseUrl}/api/v1/deposits/${deposit.body.depositId}/simulate-settle`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` }
      });

      return { userId: signUp.body.user.id, token, walletId: wallet.body.walletId };
    };

    const alice = await createFundedUser("alice-load@example.com", 10_000);
    const bob = await createFundedUser("bob-load@example.com", 5_000);
    const admin = await createFundedUser("admin-load@example.com", 0);
    await testClient.db.update(user).set({ role: "admin" }).where(eq(user.id, admin.userId));

    const startMs = performance.now();

    const transferTasks = Array.from({ length: 15 }, () =>
      jsonFetch(`${baseUrl}/api/v1/transfers`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${alice.token}`,
          "idempotency-key": `trf-${randomUUID()}`
        },
        body: JSON.stringify({ toWalletId: bob.walletId, amountCents: 1_000, currency: "USD" })
      })
    );

    const withdrawalTasks = Array.from({ length: 10 }, () =>
      jsonFetch(`${baseUrl}/api/v1/withdrawals`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${alice.token}`,
          "idempotency-key": `wdr-${randomUUID()}`
        },
        body: JSON.stringify({ amountCents: 1_000, currency: "USD" })
      })
    );

    const opposingTransferTasks = Array.from({ length: 5 }, () =>
      jsonFetch(`${baseUrl}/api/v1/transfers`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bob.token}`,
          "idempotency-key": `opp-${randomUUID()}`
        },
        body: JSON.stringify({ toWalletId: alice.walletId, amountCents: 500, currency: "USD" })
      })
    );

    const results = await Promise.all([
      ...transferTasks,
      ...withdrawalTasks,
      ...opposingTransferTasks
    ]);
    const elapsedMs = Math.round(performance.now() - startMs);

    const succeeded = results.filter((r) => r.status === 201).length;
    const rejectedInsufficient = results.filter((r) => r.status === 422).length;
    const serverErrors = results.filter((r) => r.status >= 500);

    const aliceWallet = await jsonFetch<{ availableBalance: number }>(`${baseUrl}/api/v1/wallet`, {
      headers: { authorization: `Bearer ${alice.token}` }
    });
    const bobWallet = await jsonFetch<{ availableBalance: number }>(`${baseUrl}/api/v1/wallet`, {
      headers: { authorization: `Bearer ${bob.token}` }
    });
    const reconciliation = await jsonFetch<{
      isBalanced: boolean;
      totalDebits: number;
      totalCredits: number;
      discrepancies: unknown[];
    }>(`${baseUrl}/api/v1/admin/reconciliation`, {
      headers: { authorization: `Bearer ${admin.token}` }
    });

    console.log("Concurrency Verification Summary:");
    console.log({
      totalRequests: results.length,
      succeeded201: succeeded,
      rejectedInsufficient422: rejectedInsufficient,
      serverErrors5xx: serverErrors.length,
      elapsedMs,
      aliceBalanceCents: aliceWallet.body.availableBalance,
      bobBalanceCents: bobWallet.body.availableBalance,
      reconciliation: reconciliation.body
    });

    if (serverErrors.length > 0) {
      throw new Error(`Observed ${serverErrors.length} 5xx server errors under concurrency`);
    }
    if (aliceWallet.body.availableBalance < 0 || bobWallet.body.availableBalance < 0) {
      throw new Error("Negative wallet balance detected!");
    }
    if (!reconciliation.body.isBalanced || reconciliation.body.discrepancies.length > 0) {
      throw new Error("Global trial-balance reconciliation failed!");
    }
  } finally {
    await cleanTestDatabase(testClient.db);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await testClient.close();
  }
}

await main();
