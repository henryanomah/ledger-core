import { createApp } from "./app.js";
import { parseEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { createDb } from "./db/client.js";

const config = parseEnv(process.env);
const logger = createLogger(config.logLevel);
const database = createDb(config.databaseUrl);
const app = createApp({ db: database.db, logger });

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
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
