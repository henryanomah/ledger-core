import { describe, expect, it, vi } from "vitest";
import { StripeDepositProvider } from "./provider.ts";

describe("StripeDepositProvider", () => {
  it("creates a PaymentIntent with minor units, lowercase currency, metadata, and idempotencyKey", async () => {
    const createMock = vi.fn().mockResolvedValue({
      id: "pi_test_123",
      client_secret: "pi_test_123_secret_abc"
    });

    const provider = new StripeDepositProvider({
      paymentIntents: { create: createMock }
    } as never);

    expect(provider.name).toBe("stripe");

    const result = await provider.createIntent({
      depositId: "dep-1",
      amountCents: 4500,
      currency: "USD"
    });

    expect(createMock).toHaveBeenCalledWith(
      {
        amount: 4500,
        currency: "usd",
        metadata: { depositId: "dep-1" },
        automatic_payment_methods: { enabled: true, allow_redirects: "never" }
      },
      { idempotencyKey: "deposit:dep-1" }
    );
    expect(result).toEqual({
      providerReference: "pi_test_123",
      clientSecret: "pi_test_123_secret_abc"
    });
  });
});
