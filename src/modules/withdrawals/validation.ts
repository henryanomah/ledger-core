import { z } from "zod";

export const createWithdrawalSchema = z.object({
  amountCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: z.literal("USD").default("USD")
});

export type CreateWithdrawalInput = z.infer<typeof createWithdrawalSchema>;

/**
 * Validates and parses a withdrawal initiation request payload.
 */
export function parseCreateWithdrawalInput(raw: unknown): CreateWithdrawalInput {
  return createWithdrawalSchema.parse(raw);
}
