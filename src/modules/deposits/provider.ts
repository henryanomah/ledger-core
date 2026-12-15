import { randomUUID } from "node:crypto";
import type Stripe from "stripe";

export interface CreateDepositIntentInput {
  depositId: string;
  amountCents: number;
  currency: string;
}

export interface DepositIntentResult {
  providerReference: string;
  clientSecret?: string | undefined;
}

export interface DepositProvider {
  readonly name: string;
  createIntent(input: CreateDepositIntentInput): Promise<DepositIntentResult>;
}

/**
 * In-process deposit provider for verifying the deposit lifecycle without external network calls.
 */
export class SimulatedDepositProvider implements DepositProvider {
  readonly name = "simulated";

  async createIntent(_input: CreateDepositIntentInput): Promise<DepositIntentResult> {
    return {
      providerReference: `sim_dep_${randomUUID()}`
    };
  }
}

/**
 * Stripe Test Mode DepositProvider backed by PaymentIntents.
 */
export class StripeDepositProvider implements DepositProvider {
  readonly name = "stripe";

  constructor(private readonly stripe: Stripe) {}

  async createIntent(input: CreateDepositIntentInput): Promise<DepositIntentResult> {
    const intent = await this.stripe.paymentIntents.create(
      {
        amount: input.amountCents,
        currency: input.currency.toLowerCase(),
        metadata: { depositId: input.depositId },
        automatic_payment_methods: { enabled: true, allow_redirects: "never" }
      },
      { idempotencyKey: `deposit:${input.depositId}` }
    );

    return {
      providerReference: intent.id,
      clientSecret: intent.client_secret ?? undefined
    };
  }
}
