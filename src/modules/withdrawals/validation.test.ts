import { describe, expect, it } from "vitest";
import { parseCreateWithdrawalInput } from "./validation.ts";

describe("parseCreateWithdrawalInput", () => {
  it("accepts positive integer amountCents with default USD currency", () => {
    expect(parseCreateWithdrawalInput({ amountCents: 2000 })).toEqual({
      amountCents: 2000,
      currency: "USD"
    });
  });

  it("rejects zero, negative, non-integer, or unsupported currency", () => {
    expect(() => parseCreateWithdrawalInput({ amountCents: 0 })).toThrow();
    expect(() => parseCreateWithdrawalInput({ amountCents: -100 })).toThrow();
    expect(() => parseCreateWithdrawalInput({ amountCents: 12.5 })).toThrow();
    expect(() => parseCreateWithdrawalInput({ amountCents: 500, currency: "EUR" })).toThrow();
  });
});
