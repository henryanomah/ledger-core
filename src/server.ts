import Stripe from "stripe";
import { createApp } from "./app.ts";
import { parseEnv } from "./config/env.ts";
import { createLogger } from "./config/logger.ts";
import { createDb } from "./db/client.ts";
import { createAuth } from "./modules/auth/auth.ts";
import { createAuthMiddleware } from "./modules/auth/middleware.ts";
import { StripeDepositProvider } from "./modules/deposits/provider.ts";
import { LedgerService } from "./modules/ledger/service.ts";
import { provisionUserWallet } from "./modules/wallets/service.ts";

const config = parseEnv(process.env);
const logger = createLogger(config.logLevel);
const database = createDb(config.databaseUrl);

await LedgerService.ensureSystemAccounts(database.db);

const auth = createAuth({
  db: database.db,
  secret: config.betterAuthSecret,
  baseURL: config.betterAuthUrl,
  onUserCreated: async (userId) => {
    await provisionUserWallet(database.db, userId);
  }
});
const authMiddleware = createAuthMiddleware(auth);

const corsOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean)
  : [config.betterAuthUrl];

const stripeClient = new Stripe(config.stripeSecretKey);
const app = createApp({
  db: database.db,
  logger,
  auth,
  authMiddleware,
  depositProvider: new StripeDepositProvider(stripeClient),
  stripeWebhook: {
    stripe: stripeClient,
    webhookSecret: config.stripeWebhookSecret
  },
  corsOrigins,
  ...(config.metricsToken ? { metricsToken: config.metricsToken } : {})
});

const server = app.listen(config.port, () => {
  logger.info({ port: config.port, env: config.nodeEnv }, "LedgerCore server listening");
});

function shutdown(signal: string): void {
  logger.info({ signal }, "Shutting down server");
  server.close(() => {
    void database
      .close()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        logger.error({ err: error }, "Failed to close database pool during shutdown");
        process.exit(1);
      });
  });
}

process.on("SIGINT", () => {
  shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  shutdown("SIGTERM");
});
