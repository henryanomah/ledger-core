import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { parseEnv } from "../../src/config/env.ts";
import { createLogger } from "../../src/config/logger.ts";
import type { DatabaseClient } from "../../src/db/client.ts";
import { createAuth } from "../../src/modules/auth/auth.ts";
import { cleanTestDatabase, setupTestDb } from "../helpers/testDb.ts";

describe("Authentication lifecycle & session revocation", () => {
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
    app = createApp({
      db: testClient.db,
      logger: createLogger("silent"),
      auth
    });
  });

  beforeEach(async () => {
    await cleanTestDatabase(testClient.db);
  });

  afterAll(async () => {
    await cleanTestDatabase(testClient.db);
    await testClient.close();
  });

  it("supports sign-up, sign-in with cookie and Bearer token, and revokes session on sign-out", async () => {
    const signUpRes = await request(app).post("/api/auth/sign-up/email").send({
      name: "Alice",
      email: "alice@example.com",
      password: "Password123!"
    });

    expect(signUpRes.status).toBe(200);
    expect(signUpRes.body.user.email).toBe("alice@example.com");
    expect(signUpRes.body.user.role).toBe("user");

    const signInRes = await request(app).post("/api/auth/sign-in/email").send({
      email: "alice@example.com",
      password: "Password123!"
    });

    expect(signInRes.status).toBe(200);
    const bearerToken = signInRes.body.token as string;
    const cookies = signInRes.headers["set-cookie"];
    expect(bearerToken).toBeTruthy();
    expect(cookies).toBeDefined();

    const cookieSessionRes = await request(app)
      .get("/api/auth/get-session")
      .set("Cookie", cookies!);
    expect(cookieSessionRes.status).toBe(200);
    expect(cookieSessionRes.body.user.email).toBe("alice@example.com");

    const bearerSessionRes = await request(app)
      .get("/api/auth/get-session")
      .set("Authorization", `Bearer ${bearerToken}`);
    expect(bearerSessionRes.status).toBe(200);
    expect(bearerSessionRes.body.user.email).toBe("alice@example.com");

    const signOutRes = await request(app)
      .post("/api/auth/sign-out")
      .set("Authorization", `Bearer ${bearerToken}`);
    expect(signOutRes.status).toBe(200);

    const revokedBearerRes = await request(app)
      .get("/api/auth/get-session")
      .set("Authorization", `Bearer ${bearerToken}`);
    expect(revokedBearerRes.status).toBe(200);
    expect(revokedBearerRes.body).toBeNull();
  });
});
