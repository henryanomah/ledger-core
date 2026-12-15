import { describe, expect, it } from "vitest";
import {
  createMetrics,
  isValidMetricsToken,
  recordLedgerTransaction,
  recordReconciliationDiscrepancy,
  recordStripeWebhook
} from "./metrics.ts";

describe("isValidMetricsToken", () => {
  it("accepts exact Bearer token and rejects missing, malformed, or wrong tokens", () => {
    expect(isValidMetricsToken("Bearer super-secret-token", "super-secret-token")).toBe(true);
    expect(isValidMetricsToken(undefined, "super-secret-token")).toBe(false);
    expect(isValidMetricsToken("Basic abc123", "super-secret-token")).toBe(false);
    expect(isValidMetricsToken("Bearer wrong-token", "super-secret-token")).toBe(false);
    expect(isValidMetricsToken("Bearer short", "super-secret-token")).toBe(false);
  });
});

describe("createMetrics", () => {
  it("creates isolated registries without duplicate registration errors", async () => {
    const first = createMetrics();
    const second = createMetrics();

    const output = await first.register.metrics();
    expect(output).toContain("process_cpu_");
    expect(await second.register.metrics()).toContain("process_cpu_");
  });

  it("records ledger transactions, Stripe webhooks, and reconciliation discrepancies", async () => {
    const metrics = createMetrics();

    recordLedgerTransaction("posting", "success");
    recordLedgerTransaction("reversal", "insufficient_balance");
    recordStripeWebhook("payment_intent.succeeded", "processed");
    recordStripeWebhook("unknown", "invalid_signature");
    recordReconciliationDiscrepancy();

    const output = await metrics.register.metrics();
    expect(output).toContain('ledger_transactions_total{kind="posting",status="success"} 1');
    expect(output).toContain('ledger_transactions_total{kind="reversal",status="insufficient_balance"} 1');
    expect(output).toContain('stripe_webhooks_total{event_type="payment_intent.succeeded",status="processed"} 1');
    expect(output).toContain('stripe_webhooks_total{event_type="unknown",status="invalid_signature"} 1');
    expect(output).toContain("reconciliation_discrepancies_total 1");
  });
});
