import { z } from "zod";

const nodeEnvSchema = z.enum(["development", "test", "production"]);
const logLevelSchema = z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]);

const rawEnvSchema = z
  .object({
    NODE_ENV: nodeEnvSchema.default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: logLevelSchema.default("info"),
    DATABASE_URL: z.string().url().optional(),
    TEST_DATABASE_URL: z.string().url().optional(),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.string().url().optional(),
    STRIPE_SECRET_KEY: z.string().min(1),
    STRIPE_WEBHOOK_SECRET: z.string().min(1),
    METRICS_TOKEN: z.string().min(1).optional()
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "test") {
      if (!env.TEST_DATABASE_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["TEST_DATABASE_URL"],
          message: "TEST_DATABASE_URL is required when NODE_ENV is 'test'"
        });
      }
    } else if (!env.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_URL"],
        message: "DATABASE_URL is required when NODE_ENV is not 'test'"
      });
    }

    if (env.DATABASE_URL && env.TEST_DATABASE_URL && env.TEST_DATABASE_URL === env.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TEST_DATABASE_URL"],
        message: "TEST_DATABASE_URL must differ from DATABASE_URL to prevent running tests against dev/main"
      });
    }
  });

export type NodeEnv = z.infer<typeof nodeEnvSchema>;
export type LogLevel = z.infer<typeof logLevelSchema>;

export interface AppConfig {
  nodeEnv: NodeEnv;
  port: number;
  logLevel: LogLevel;
  databaseUrl: string;
  betterAuthSecret: string;
  betterAuthUrl: string;
  stripeSecretKey: string;
  stripeWebhookSecret: string;
  metricsToken?: string;
}

/**
 * Validates runtime environment variables and selects the active database URL
 * based on NODE_ENV, enforcing strict isolation for test runs.
 */
export function parseEnv(rawEnv: Record<string, string | undefined>): AppConfig {
  const parsed = rawEnvSchema.parse(rawEnv);
  const databaseUrl = parsed.NODE_ENV === "test" ? parsed.TEST_DATABASE_URL! : parsed.DATABASE_URL!;

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    databaseUrl,
    betterAuthSecret: parsed.BETTER_AUTH_SECRET,
    betterAuthUrl: parsed.BETTER_AUTH_URL ?? `http://localhost:${parsed.PORT}`,
    stripeSecretKey: parsed.STRIPE_SECRET_KEY,
    stripeWebhookSecret: parsed.STRIPE_WEBHOOK_SECRET,
    ...(parsed.METRICS_TOKEN ? { metricsToken: parsed.METRICS_TOKEN } : {})
  };
}
