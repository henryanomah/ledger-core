import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../app.ts";
import { createLogger } from "../../config/logger.ts";
import { buildOpenApiSpec } from "./openapi.ts";

describe("OpenAPI specification and Scalar docs", () => {
  it("documents all /api/v1 and /api/auth endpoints, security schemes, and idempotency headers", () => {
    const spec = buildOpenApiSpec();

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.title).toBe("LedgerCore API");
    expect(spec.components?.securitySchemes).toHaveProperty("bearerAuth");
    expect(spec.components?.securitySchemes).toHaveProperty("sessionCookie");

    const expectedPaths = [
      "/api/v1/health",
      "/api/v1/ready",
      "/api/auth/sign-up/email",
      "/api/auth/sign-in/email",
      "/api/auth/get-session",
      "/api/auth/sign-out",
      "/api/v1/wallet",
      "/api/v1/wallet/transactions",
      "/api/v1/deposits",
      "/api/v1/deposits/{id}",
      "/api/v1/webhooks/stripe",
      "/api/v1/transfers",
      "/api/v1/withdrawals",
      "/api/v1/withdrawals/{id}",
      "/api/v1/admin/withdrawals/{id}/settle",
      "/api/v1/admin/withdrawals/{id}/fail",
      "/api/v1/admin/transactions/{id}/reverse",
      "/api/v1/admin/reconciliation"
    ];

    for (const path of expectedPaths) {
      expect(spec.paths).toHaveProperty(path);
    }

    for (const idempotentPath of ["/api/v1/deposits", "/api/v1/transfers", "/api/v1/withdrawals"]) {
      const postOp = spec.paths?.[idempotentPath]?.post;
      expect(postOp).toBeDefined();
      const paramNames = (postOp?.parameters ?? []).map((p) => ("name" in p ? p.name : ""));
      expect(paramNames).toContain("idempotency-key");
      expect(postOp?.responses).toHaveProperty("409");
      expect(postOp?.responses).toHaveProperty("422");
    }

    const walletTxParams = (spec.paths?.["/api/v1/wallet/transactions"]?.get?.parameters ?? []).map(
      (p) => ("name" in p ? p.name : "")
    );
    expect(walletTxParams).toEqual(expect.arrayContaining(["limit", "cursor"]));
  });

  it("serves GET /api/v1/openapi.json and GET /api/v1/docs", async () => {
    const app = createApp({
      db: {
        execute: async () => ({ rows: [{ ok: 1 }] })
      },
      logger: createLogger("silent")
    });

    const specRes = await request(app).get("/api/v1/openapi.json");
    expect(specRes.status).toBe(200);
    expect(specRes.headers["content-type"]).toMatch(/application\/json/);
    expect(specRes.body.openapi).toBe("3.1.0");
    expect(specRes.body.paths).toHaveProperty("/api/v1/wallet");

    const docsRes = await request(app).get("/api/v1/docs");
    expect(docsRes.status).toBe(200);
    expect(docsRes.headers["content-type"]).toMatch(/text\/html/);
    expect(docsRes.headers["content-security-policy"]).toContain("https://cdn.jsdelivr.net");
    expect(docsRes.text).toContain("/api/v1/openapi.json");
  });
});
