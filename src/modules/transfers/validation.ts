import { z } from "zod";

export const createTransferSchema = z.object({
  toWalletId: z.string().uuid(),
  amountCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: z.literal("USD").default("USD")
});

export type CreateTransferInput = z.infer<typeof createTransferSchema>;

/**
 * Validates and parses a peer-to-peer transfer request payload.
 */
export function parseCreateTransferInput(raw: unknown): CreateTransferInput {
  return createTransferSchema.parse(raw);
}
