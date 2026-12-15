import pino, { type DestinationStream, type Logger } from "pino";
import type { LogLevel } from "./env.ts";

export const REDACTED_LOG_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["stripe-signature"]',
  'res.headers["set-cookie"]',
  "password",
  "secret",
  "token",
  "apiKey",
  "stripeSecretKey",
  "stripeWebhookSecret",
  "betterAuthSecret",
  "*.password",
  "*.secret",
  "*.token",
  "*.apiKey",
  "*.stripeSecretKey",
  "*.stripeWebhookSecret",
  "*.betterAuthSecret"
];

/**
 * Creates a structured Pino logger with sensitive headers, passwords, and secrets redacted.
 */
export function createLogger(level: LogLevel, destination?: DestinationStream): Logger {
  const options = {
    level,
    redact: {
      paths: REDACTED_LOG_PATHS,
      censor: "[REDACTED]"
    }
  };

  return destination ? pino(options, destination) : pino(options);
}
