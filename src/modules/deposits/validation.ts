import { z } from "zod";

export const createDepositSchema = z.object({
  amountCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: z.literal("USD").default("USD")
});

export type CreateDepositInput = z.infer<typeof createDepositSchema>;

/**
 * Validates and parses a deposit initiation request payload.
 */
export function parseCreateDepositInput(raw: unknown): CreateDepositInput {
  return createDepositSchema.parse(raw);
}
