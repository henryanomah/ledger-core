import pino, { type Logger } from "pino";
import type { LogLevel } from "./env.js";

/**
 * Creates a structured Pino logger with sensitive HTTP headers redacted.
 */
export function createLogger(level: LogLevel): Logger {
  return pino({
    level,
    redact: {
      paths: ["req.headers.authorization", "req.headers.cookie"],
      censor: "[REDACTED]",
    },
  });
}
