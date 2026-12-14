import { describe, expect, it } from "vitest";
import { hashRequestPayload } from "./hash.ts";

describe("hashRequestPayload", () => {
  it("produces a 64-character SHA-256 hex digest", () => {
    const digest = hashRequestPayload({ amount: 1000 });
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("produces identical hashes regardless of object key order", () => {
    const a = hashRequestPayload({
      amount: 1000,
      recipientId: "user-2",
      meta: { b: 2, a: 1 }
    });
    const b = hashRequestPayload({
      meta: { a: 1, b: 2 },
      recipientId: "user-2",
      amount: 1000
    });

    expect(a).toBe(b);
  });

  it("produces different hashes for different values or array ordering", () => {
    expect(hashRequestPayload({ amount: 1000 })).not.toBe(hashRequestPayload({ amount: 1001 }));
    expect(hashRequestPayload({ items: [1, 2] })).not.toBe(hashRequestPayload({ items: [2, 1] }));
  });
});
