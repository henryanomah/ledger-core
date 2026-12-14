import { randomUUID } from "node:crypto";

export interface InitiatePayoutInput {
  withdrawalId: string;
  amountCents: number;
  currency: string;
}

export interface PayoutResult {
  providerReference: string;
}

export interface WithdrawalProvider {
  readonly name: string;
  initiatePayout(input: InitiatePayoutInput): Promise<PayoutResult>;
}

/**
 * Simulated payout rail for v1 withdrawals (ADR-0002).
 */
export class SimulatedWithdrawalProvider implements WithdrawalProvider {
  readonly name = "simulated";

  async initiatePayout(_input: InitiatePayoutInput): Promise<PayoutResult> {
    return {
      providerReference: `sim_wd_${randomUUID()}`
    };
  }
}
