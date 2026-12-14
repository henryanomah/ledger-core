import { describe, expect, it } from "vitest";
import { parseEnv } from "./env.ts";

const VALID_SECRET = "dev-secret-value-at-least-32-characters-long";

describe("parseEnv", () => {
  it("parses valid development environment and selects DATABASE_URL", () => {
    const config = parseEnv({
      NODE_ENV: "development",
      PORT: "4000",
      LOG_LEVEL: "debug",
      DATABASE_URL: "postgresql://user:pass@localhost:5432/ledger_dev",
      BETTER_AUTH_SECRET: VALID_SECRET
    });

    expect(config).toEqual({
      nodeEnv: "development",
      port: 4000,
      logLevel: "debug",
      databaseUrl: "postgresql://user:pass@localhost:5432/ledger_dev",
      betterAuthSecret: VALID_SECRET,
      betterAuthUrl: "http://localhost:4000"
    });
  });

  it("uses TEST_DATABASE_URL when NODE_ENV is test", () => {
    const config = parseEnv({
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://user:pass@localhost:5432/ledger_dev",
      TEST_DATABASE_URL: "postgresql://user:pass@localhost:5432/ledger_test",
      BETTER_AUTH_SECRET: VALID_SECRET
    });

    expect(config.nodeEnv).toBe("test");
    expect(config.databaseUrl).toBe("postgresql://user:pass@localhost:5432/ledger_test");
  });

  it("fails fast in test mode when TEST_DATABASE_URL is missing", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://user:pass@localhost:5432/ledger_dev",
        BETTER_AUTH_SECRET: VALID_SECRET
      })
    ).toThrow(/TEST_DATABASE_URL/);
  });

  it("fails fast when TEST_DATABASE_URL equals DATABASE_URL", () => {
    const sameUrl = "postgresql://user:pass@localhost:5432/ledger_dev";

    expect(() =>
      parseEnv({
        NODE_ENV: "test",
        DATABASE_URL: sameUrl,
        TEST_DATABASE_URL: sameUrl,
        BETTER_AUTH_SECRET: VALID_SECRET
      })
    ).toThrow(/TEST_DATABASE_URL.*DATABASE_URL/);
  });

  it("fails fast in non-test mode when DATABASE_URL is missing", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "development",
        BETTER_AUTH_SECRET: VALID_SECRET
      })
    ).toThrow(/DATABASE_URL/);
  });

  it("fails fast when BETTER_AUTH_SECRET is missing", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "test",
        TEST_DATABASE_URL: "postgresql://user:pass@localhost:5432/ledger_test"
      })
    ).toThrow(/BETTER_AUTH_SECRET/);
  });
});
