import { randomUUID } from "node:crypto";

export interface CreateDepositIntentInput {
  depositId: string;
  amountCents: number;
  currency: string;
}

export interface DepositIntentResult {
  providerReference: string;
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

  async createIntent(
    _input: CreateDepositIntentInput,
  ): Promise<DepositIntentResult> {
    return {
      providerReference: `sim_dep_${randomUUID()}`,
    };
  }
}
