import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "./logger.ts";

describe("createLogger redaction", () => {
  it("redacts authorization, cookies, stripe signatures, passwords, and Stripe/auth secrets", () => {
    const stream = new PassThrough();
    const chunks: string[] = [];
    stream.on("data", (chunk: Buffer) => {
      chunks.push(chunk.toString("utf8"));
    });

    const logger = createLogger("info", stream);

    logger.info(
      {
        req: {
          headers: {
            authorization: "Bearer super-secret-jwt",
            cookie: "better-auth.session_token=abc123",
            "stripe-signature": "t=123,v1=sig"
          }
        },
        password: "user-password-123",
        stripeSecretKey: "sk_test_12345",
        stripeWebhookSecret: "whsec_12345",
        betterAuthSecret: "better-auth-secret-value",
        nested: {
          password: "nested-password",
          secret: "nested-secret",
          token: "nested-token"
        }
      },
      "Security redaction check"
    );

    const record = JSON.parse(chunks.join("").trim()) as {
      req: { headers: Record<string, string> };
      password: string;
      stripeSecretKey: string;
      stripeWebhookSecret: string;
      betterAuthSecret: string;
      nested: Record<string, string>;
    };

    expect(record.req.headers.authorization).toBe("[REDACTED]");
    expect(record.req.headers.cookie).toBe("[REDACTED]");
    expect(record.req.headers["stripe-signature"]).toBe("[REDACTED]");
    expect(record.password).toBe("[REDACTED]");
    expect(record.stripeSecretKey).toBe("[REDACTED]");
    expect(record.stripeWebhookSecret).toBe("[REDACTED]");
    expect(record.betterAuthSecret).toBe("[REDACTED]");
    expect(record.nested.password).toBe("[REDACTED]");
    expect(record.nested.secret).toBe("[REDACTED]");
    expect(record.nested.token).toBe("[REDACTED]");
  });
});
