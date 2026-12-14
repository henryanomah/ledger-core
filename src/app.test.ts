import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { createLogger } from "./config/logger.ts";

describe("GET /api/v1/health", () => {
  it("returns 200 OK when PostgreSQL is reachable", async () => {
    const app = createApp({
      db: {
        execute: async () => ({ rows: [{ ok: 1 }] })
      },
      logger: createLogger("silent")
    });

    const response = await request(app).get("/api/v1/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ok",
      database: "reachable"
    });
  });

  it("returns 503 Service Unavailable when PostgreSQL is unreachable", async () => {
    const app = createApp({
      db: {
        execute: async () => {
          throw new Error("ECONNREFUSED");
        }
      },
      logger: createLogger("silent")
    });

    const response = await request(app).get("/api/v1/health");

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: "error",
      database: "unreachable"
    });
  });
});
