import { describe, expect, it } from "vitest";
import { parseCreateTransferInput } from "./validation.ts";

describe("parseCreateTransferInput", () => {
  it("accepts a valid recipient UUID and positive integer amountCents", () => {
    const toWalletId = "11111111-1111-4111-8111-111111111111";
    expect(parseCreateTransferInput({ toWalletId, amountCents: 1500 })).toEqual({
      toWalletId,
      amountCents: 1500,
      currency: "USD"
    });
  });

  it("rejects invalid toWalletId or non-positive/float amountCents", () => {
    expect(() =>
      parseCreateTransferInput({ toWalletId: "not-a-uuid", amountCents: 500 })
    ).toThrow();
    expect(() =>
      parseCreateTransferInput({
        toWalletId: "11111111-1111-4111-8111-111111111111",
        amountCents: 0
      })
    ).toThrow();
    expect(() =>
      parseCreateTransferInput({
        toWalletId: "11111111-1111-4111-8111-111111111111",
        amountCents: 12.5
      })
    ).toThrow();
  });
});
