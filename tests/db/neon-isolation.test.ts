import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { createLogger } from "../../src/config/logger.ts";
import { createDb, type DatabaseClient } from "../../src/db/client.ts";
import { ledgerAccounts } from "../../src/db/schema/index.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Neon test branch isolation & health integration", () => {
  let testClient: DatabaseClient;

  beforeAll(async () => {
    testClient = await setupTestDb();
  });

  beforeEach(async () => {
    await cleanTestDatabase(testClient.db);
  });

  afterAll(async () => {
    await cleanTestDatabase(testClient.db);
    await testClient.close();
  });

  it("returns 200 OK from GET /api/v1/health against the Neon test branch", async () => {
    const app = createApp({
      db: testClient.db,
      logger: createLogger("silent")
    });

    const response = await request(app).get("/api/v1/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ok",
      database: "reachable"
    });
  });

  it("runs migrations and writes/cleans data on TEST_DATABASE_URL without touching DATABASE_URL", async () => {
    const markerName = `isolation-probe-${Date.now()}`;
    await testClient.db.insert(ledgerAccounts).values({
      name: markerName,
      accountType: "asset",
      currency: "USD",
      allowNegative: false,
      balance: 0
    });

    const testRows = await testClient.db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.name, markerName));
    expect(testRows).toHaveLength(1);

    const devDatabaseUrl = process.env.DATABASE_URL;
    if (devDatabaseUrl) {
      const devClient = createDb(devDatabaseUrl);
      try {
        const regClassResult = await devClient.db.execute<{ tbl: string | null }>(
          sql`SELECT to_regclass('public.ledger_accounts') AS tbl`
        );
        const tableExistsOnDev = regClassResult.rows[0]?.tbl !== null;

        if (tableExistsOnDev) {
          const devRows = await devClient.db
            .select()
            .from(ledgerAccounts)
            .where(eq(ledgerAccounts.name, markerName));
          expect(devRows).toHaveLength(0);
        } else {
          expect(tableExistsOnDev).toBe(false);
        }
      } finally {
        await devClient.close();
      }
    }

    await cleanTestDatabase(testClient.db);
    const afterCleanup = await testClient.db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.name, markerName));
    expect(afterCleanup).toHaveLength(0);
  });
});
