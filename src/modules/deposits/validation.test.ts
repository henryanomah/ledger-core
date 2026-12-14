import { describe, expect, it } from "vitest";
import { parseCreateDepositInput } from "./validation.ts";

describe("parseCreateDepositInput", () => {
  it("accepts positive integer amountCents with default USD currency", () => {
    expect(parseCreateDepositInput({ amountCents: 2500 })).toEqual({
      amountCents: 2500,
      currency: "USD"
    });
  });

  it("rejects zero, negative, non-integer, or missing amountCents", () => {
    expect(() => parseCreateDepositInput({ amountCents: 0 })).toThrow();
    expect(() => parseCreateDepositInput({ amountCents: -500 })).toThrow();
    expect(() => parseCreateDepositInput({ amountCents: 12.5 })).toThrow();
    expect(() => parseCreateDepositInput({})).toThrow();
  });

  it("rejects unsupported currencies", () => {
    expect(() => parseCreateDepositInput({ amountCents: 1000, currency: "EUR" })).toThrow();
  });
});
