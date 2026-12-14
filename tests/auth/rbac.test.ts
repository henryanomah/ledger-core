import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { parseEnv } from "../../src/config/env.ts";
import { createLogger } from "../../src/config/logger.ts";
import type { DatabaseClient } from "../../src/db/client.ts";
import { user } from "../../src/db/schema/index.ts";
import { createAuth } from "../../src/modules/auth/auth.ts";
import { createAuthMiddleware } from "../../src/modules/auth/middleware.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Admin RBAC guard (requireAdmin)", () => {
  let testClient: DatabaseClient;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    testClient = await setupTestDb();
    const config = parseEnv(process.env);
    const auth = createAuth({
      db: testClient.db,
      secret: config.betterAuthSecret,
      baseURL: config.betterAuthUrl,
      onUserCreated: async () => {}
    });
    const authMiddleware = createAuthMiddleware(auth);
    app = createApp({
      db: testClient.db,
      logger: createLogger("silent"),
      auth,
      authMiddleware
    });
    app.get("/api/v1/admin/ping", authMiddleware.requireAdmin, (_req, res) => {
      res.status(200).json({ ok: true });
    });
  });

  beforeEach(async () => {
    await cleanTestDatabase(testClient.db);
  });

  afterAll(async () => {
    await cleanTestDatabase(testClient.db);
    await testClient.close();
  });

  it("returns 401 when unauthenticated, 403 for standard user, and 200 for admin", async () => {
    const unauthRes = await request(app).get("/api/v1/admin/ping");
    expect(unauthRes.status).toBe(401);

    const signUpRes = await request(app).post("/api/auth/sign-up/email").send({
      name: "Carol",
      email: "carol@example.com",
      password: "Password123!"
    });
    expect(signUpRes.status).toBe(200);
    const token = signUpRes.body.token as string;
    const userId = signUpRes.body.user.id as string;

    const userRes = await request(app)
      .get("/api/v1/admin/ping")
      .set("Authorization", `Bearer ${token}`);
    expect(userRes.status).toBe(403);

    await testClient.db.update(user).set({ role: "admin" }).where(eq(user.id, userId));

    const adminRes = await request(app)
      .get("/api/v1/admin/ping")
      .set("Authorization", `Bearer ${token}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body).toEqual({ ok: true });
  });
});
