import { PassThrough } from "node:stream";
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

describe("Security middleware (helmet and rate limiting)", () => {
  it("sets Helmet security headers and omits X-Powered-By", async () => {
    const app = createApp({
      db: {
        execute: async () => ({ rows: [{ ok: 1 }] })
      },
      logger: createLogger("silent")
    });

    const response = await request(app).get("/api/v1/health");

    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });

  it("enforces rate limiting on /api/v1 routes when authMiddleware is mounted", async () => {
    const app = createApp({
      db: {
        execute: async () => ({ rows: [{ ok: 1 }] })
      },
      logger: createLogger("silent"),
      authMiddleware: {
        requireAuth: (_req, res) => {
          res.status(401).json({ error: "Unauthorized" });
        },
        requireAdmin: (_req, res) => {
          res.status(403).json({ error: "Forbidden" });
        }
      },
      rateLimit: { apiMax: 2, windowMs: 60_000 }
    });

    const first = await request(app).get("/api/v1/wallet");
    const second = await request(app).get("/api/v1/wallet");
    const third = await request(app).get("/api/v1/wallet");
    const health = await request(app).get("/api/v1/health");

    expect(first.status).toBe(401);
    expect(second.status).toBe(401);
    expect(third.status).toBe(429);
    expect(third.body).toEqual({
      error: "Too many requests, please try again later"
    });
    expect(health.status).toBe(200);
  });

  it("enforces rate limiting on /api/auth routes", async () => {
    const app = createApp({
      db: {
        execute: async () => ({ rows: [{ ok: 1 }] })
      },
      logger: createLogger("silent"),
      auth: {
        handler: async () =>
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
      } as never,
      rateLimit: { authMax: 1, windowMs: 60_000 }
    });

    const first = await request(app).post("/api/auth/sign-in/email");
    const second = await request(app).post("/api/auth/sign-in/email");

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(second.body).toEqual({
      error: "Too many authentication requests, please try again later"
    });
  });

  it("allows configured CORS origins with credentials and blocks unlisted origins", async () => {
    const app = createApp({
      db: {
        execute: async () => ({ rows: [{ ok: 1 }] })
      },
      logger: createLogger("silent"),
      corsOrigins: ["https://app.example.com"]
    });

    const allowed = await request(app)
      .get("/api/v1/health")
      .set("Origin", "https://app.example.com");
    const blocked = await request(app)
      .get("/api/v1/health")
      .set("Origin", "https://evil.example.com");

    expect(allowed.headers["access-control-allow-origin"]).toBe("https://app.example.com");
    expect(allowed.headers["access-control-allow-credentials"]).toBe("true");
    expect(blocked.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("returns structured JSON 500 for unhandled errors", async () => {
    const app = createApp({
      db: {
        execute: async () => ({ rows: [{ ok: 1 }] })
      },
      logger: createLogger("silent"),
      authMiddleware: {
        requireAuth: (_req, _res, next) => {
          next(new Error("Unexpected database failure"));
        },
        requireAdmin: (_req, res) => {
          res.status(403).json({ error: "Forbidden" });
        }
      }
    });

    const response = await request(app).get("/api/v1/wallet");

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: "Internal server error" });
  });
});

describe("Observability, readiness, and X-Request-Id correlation", () => {
  it("returns structured readiness status on GET /api/v1/ready", async () => {
    const readyApp = createApp({
      db: { execute: async () => ({ rows: [{ ok: 1 }] }) },
      logger: createLogger("silent")
    });
    const downApp = createApp({
      db: {
        execute: async () => {
          throw new Error("DB down");
        }
      },
      logger: createLogger("silent")
    });

    const okRes = await request(readyApp).get("/api/v1/ready");
    const errRes = await request(downApp).get("/api/v1/ready");

    expect(okRes.status).toBe(200);
    expect(okRes.body).toMatchObject({
      status: "ready",
      checks: { database: "reachable" }
    });
    expect(typeof okRes.body.uptimeSeconds).toBe("number");

    expect(errRes.status).toBe(503);
    expect(errRes.body).toMatchObject({
      status: "not_ready",
      checks: { database: "unreachable" }
    });
  });

  it("generates and propagates X-Request-Id and emits redacted structured request logs", async () => {
    const stream = new PassThrough();
    const lines: string[] = [];
    stream.on("data", (chunk: Buffer) => {
      lines.push(chunk.toString("utf8"));
    });

    const app = createApp({
      db: { execute: async () => ({ rows: [{ ok: 1 }] }) },
      logger: createLogger("info", stream)
    });

    const generatedRes = await request(app)
      .get("/api/v1/health")
      .set("Authorization", "Bearer secret-token");
    expect(generatedRes.headers["x-request-id"]).toBeTruthy();

    const propagatedRes = await request(app)
      .get("/api/v1/health")
      .set("X-Request-Id", "req-correlation-123");
    expect(propagatedRes.headers["x-request-id"]).toBe("req-correlation-123");

    const parsedLogs = lines
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(parsedLogs).toHaveLength(2);
    const firstLog = parsedLogs[0]!;
    const secondLog = parsedLogs[1]!;
    expect(firstLog.req).toMatchObject({
      id: generatedRes.headers["x-request-id"],
      method: "GET",
      url: "/api/v1/health",
      headers: {
        authorization: "[REDACTED]"
      }
    });
    expect(firstLog.res).toMatchObject({ statusCode: 200 });
    expect(typeof firstLog.responseTime).toBe("number");
    expect(secondLog.req).toMatchObject({
      id: "req-correlation-123",
      method: "GET",
      url: "/api/v1/health"
    });
  });

  it("exposes Prometheus metrics at GET /metrics and enforces optional metricsToken", async () => {
    const openApp = createApp({
      db: { execute: async () => ({ rows: [{ ok: 1 }] }) },
      logger: createLogger("silent")
    });

    await request(openApp).get("/api/v1/health");
    const openMetrics = await request(openApp).get("/metrics");

    expect(openMetrics.status).toBe(200);
    expect(openMetrics.headers["content-type"]).toContain("text/plain");
    expect(openMetrics.text).toContain('http_requests_total{method="GET",route="/api/v1/health",status_code="200"} 1');
    expect(openMetrics.text).toContain("http_request_duration_seconds_bucket");

    const protectedApp = createApp({
      db: { execute: async () => ({ rows: [{ ok: 1 }] }) },
      logger: createLogger("silent"),
      metricsToken: "metrics-secret-123"
    });

    const unauthorized = await request(protectedApp).get("/metrics");
    const authorized = await request(protectedApp)
      .get("/metrics")
      .set("Authorization", "Bearer metrics-secret-123");

    expect(unauthorized.status).toBe(401);
    expect(authorized.status).toBe(200);
    expect(authorized.text).toContain("process_cpu_");
  });
});
