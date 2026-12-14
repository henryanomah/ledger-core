import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema/index.ts";

export type AppDatabase = NodePgDatabase<typeof schema>;
export type AppTransaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

export interface DatabaseClient {
  db: AppDatabase;
  close: () => Promise<void>;
}

/**
 * Creates a PostgreSQL connection pool and schema-typed Drizzle ORM client.
 */
export function createDb(databaseUrl: string): DatabaseClient {
  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema });

  return {
    db,
    close: () => pool.end()
  };
}
