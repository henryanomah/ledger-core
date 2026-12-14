import { defineConfig } from "drizzle-kit";
import { parseEnv } from "./src/config/env.ts";

const config = parseEnv(process.env);

export default defineConfig({
  schema: [
    "./src/modules/auth/schema.ts",
    "./src/modules/deposits/schema.ts",
    "./src/modules/idempotency/schema.ts",
    "./src/modules/ledger/schema.ts",
    "./src/modules/transfers/schema.ts",
    "./src/modules/wallets/schema.ts",
    "./src/modules/withdrawals/schema.ts"
  ],
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: config.databaseUrl
  }
});
