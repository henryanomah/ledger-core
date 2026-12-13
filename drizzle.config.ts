import { defineConfig } from "drizzle-kit";
import { parseEnv } from "./src/config/env.js";

const config = parseEnv(process.env);

export default defineConfig({
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: config.databaseUrl
  }
});
