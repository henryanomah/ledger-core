import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import { createDb, type DatabaseClient } from "../../src/db/client.js";
import { systemMetadata } from "../../src/db/schema/index.js";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.js";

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
    const markerKey = `isolation-probe-${Date.now()}`;
    await testClient.db.insert(systemMetadata).values({
      key: markerKey,
      value: "test-branch-only"
    });

    const testRows = await testClient.db
      .select()
      .from(systemMetadata)
      .where(eq(systemMetadata.key, markerKey));
    expect(testRows).toHaveLength(1);

    const devDatabaseUrl = process.env.DATABASE_URL;
    if (devDatabaseUrl) {
      const devClient = createDb(devDatabaseUrl);
      try {
        const regClassResult = await devClient.db.execute<{ tbl: string | null }>(
          sql`SELECT to_regclass('public.system_metadata') AS tbl`
        );
        const tableExistsOnDev = regClassResult.rows[0]?.tbl !== null;

        if (tableExistsOnDev) {
          const devRows = await devClient.db
            .select()
            .from(systemMetadata)
            .where(eq(systemMetadata.key, markerKey));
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
      .from(systemMetadata)
      .where(eq(systemMetadata.key, markerKey));
    expect(afterCleanup).toHaveLength(0);
  });
});
