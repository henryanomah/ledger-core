import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { parseEnv } from "../../src/config/env.ts";
import { createDb, type AppDatabase, type DatabaseClient } from "../../src/db/client.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_FOLDER = path.resolve(__dirname, "../../drizzle");

/**
 * Connects strictly to TEST_DATABASE_URL (enforced by parseEnv) and applies Drizzle migrations.
 */
export async function setupTestDb(): Promise<DatabaseClient> {
  const config = parseEnv(process.env);
  if (config.nodeEnv !== "test") {
    throw new Error(`Expected NODE_ENV === "test", received "${config.nodeEnv}"`);
  }

  const client = createDb(config.databaseUrl);
  await migrate(client.db, { migrationsFolder: MIGRATIONS_FOLDER });
  return client;
}

/**
 * Truncates all application tables in the public schema on the test database.
 */
export async function cleanTestDatabase(db: AppDatabase): Promise<void> {
  const result = await db.execute<{ tablename: string }>(sql`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename <> '__drizzle_migrations'
  `);

  if (result.rows.length === 0) {
    return;
  }

  const quotedTables = result.rows
    .map((row) => `"public"."${row.tablename.replace(/"/g, "\"\"")}"`)
    .join(", ");

  await db.execute(sql.raw(`TRUNCATE TABLE ${quotedTables} RESTART IDENTITY CASCADE`));
}
