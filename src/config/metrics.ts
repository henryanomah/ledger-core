import { timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import { Counter, Histogram, Registry, collectDefaultMetrics } from "prom-client";

export type LedgerTransactionKind = "posting" | "reversal";
export type LedgerTransactionStatus = "success" | "insufficient_balance" | "error";
export type StripeWebhookStatus = "processed" | "duplicate" | "invalid_signature" | "error";

export interface AppMetrics {
  register: Registry;
  middleware: RequestHandler;
  ledgerTransactionsTotal: Counter<"kind" | "status">;
  stripeWebhooksTotal: Counter<"event_type" | "status">;
  reconciliationDiscrepanciesTotal: Counter;
}

let activeMetrics: AppMetrics | null = null;

function getBoundedRouteLabel(req: Request): string {
  const route = req.route as { path?: unknown } | undefined;
  if (route && typeof route.path === "string") {
    return `${req.baseUrl}${route.path}`;
  }
  return "unmatched";
}

/**
 * Verifies a Bearer token against the configured metrics token in constant time.
 */
export function isValidMetricsToken(
  authorizationHeader: string | undefined,
  expectedToken: string
): boolean {
  if (!authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
    return false;
  }

  const provided = authorizationHeader.slice("Bearer ".length).trim();
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expectedToken, "utf8");

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Records a ledger posting or reversal outcome.
 */
export function recordLedgerTransaction(
  kind: LedgerTransactionKind,
  status: LedgerTransactionStatus
): void {
  activeMetrics?.ledgerTransactionsTotal.inc({ kind, status });
}

/**
 * Records a Stripe webhook processing outcome.
 */
export function recordStripeWebhook(eventType: string, status: StripeWebhookStatus): void {
  activeMetrics?.stripeWebhooksTotal.inc({ event_type: eventType, status });
}

/**
 * Increments when ledger reconciliation detects an imbalance or account discrepancy.
 */
export function recordReconciliationDiscrepancy(): void {
  activeMetrics?.reconciliationDiscrepanciesTotal.inc();
}

/**
 * Creates an isolated Prometheus registry with Node.js default, HTTP, and ledger business metrics.
 */
export function createMetrics(): AppMetrics {
  const register = new Registry();
  collectDefaultMetrics({ register });

  const httpRequestsTotal = new Counter({
    name: "http_requests_total",
    help: "Total number of HTTP requests",
    labelNames: ["method", "route", "status_code"] as const,
    registers: [register]
  });

  const httpRequestDurationSeconds = new Histogram({
    name: "http_request_duration_seconds",
    help: "Duration of HTTP requests in seconds",
    labelNames: ["method", "route", "status_code"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register]
  });

  const ledgerTransactionsTotal = new Counter({
    name: "ledger_transactions_total",
    help: "Total number of double-entry ledger transactions by kind and outcome",
    labelNames: ["kind", "status"] as const,
    registers: [register]
  });

  const stripeWebhooksTotal = new Counter({
    name: "stripe_webhooks_total",
    help: "Total number of Stripe webhook deliveries by event type and outcome",
    labelNames: ["event_type", "status"] as const,
    registers: [register]
  });

  const reconciliationDiscrepanciesTotal = new Counter({
    name: "reconciliation_discrepancies_total",
    help: "Total number of ledger reconciliation runs that detected a discrepancy",
    registers: [register]
  });

  const middleware: RequestHandler = (req: Request, res: Response, next) => {
    if (req.path === "/metrics") {
      next();
      return;
    }

    const startNs = process.hrtime.bigint();
    res.once("finish", () => {
      const durationSeconds = Number(process.hrtime.bigint() - startNs) / 1e9;
      const labels = {
        method: req.method,
        route: getBoundedRouteLabel(req),
        status_code: String(res.statusCode)
      };
      httpRequestsTotal.inc(labels);
      httpRequestDurationSeconds.observe(labels, durationSeconds);
    });

    next();
  };

  const instance: AppMetrics = {
    register,
    middleware,
    ledgerTransactionsTotal,
    stripeWebhooksTotal,
    reconciliationDiscrepanciesTotal
  };
  activeMetrics = instance;

  return instance;
}
