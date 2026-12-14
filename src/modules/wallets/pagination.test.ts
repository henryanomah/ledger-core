import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, parseWalletTransactionsQuery } from "./pagination.ts";

describe("wallet transaction pagination", () => {
  it("round-trips an opaque cursor containing createdAt and id", () => {
    const input = {
      createdAt: new Date("2026-12-14T15:30:00.123Z"),
      id: "11111111-1111-4111-8111-111111111111"
    };

    const token = encodeCursor(input);
    expect(token).not.toContain("{");
    expect(decodeCursor(token)).toEqual(input);
  });

  it("rejects malformed or tampered cursors", () => {
    expect(() => decodeCursor("not-base64-json!")).toThrow();
    expect(() =>
      decodeCursor(Buffer.from(JSON.stringify({ createdAt: "bad", id: "123" })).toString("base64url"))
    ).toThrow();
  });

  it("validates query limit bounds and defaults to 20", () => {
    expect(parseWalletTransactionsQuery({})).toEqual({
      limit: 20,
      cursor: undefined
    });

    const cursor = encodeCursor({
      createdAt: new Date("2026-12-14T15:30:00.000Z"),
      id: "11111111-1111-4111-8111-111111111111"
    });
    expect(parseWalletTransactionsQuery({ limit: "10", cursor })).toEqual({
      limit: 10,
      cursor: {
        createdAt: new Date("2026-12-14T15:30:00.000Z"),
        id: "11111111-1111-4111-8111-111111111111"
      }
    });

    expect(() => parseWalletTransactionsQuery({ limit: "0" })).toThrow();
    expect(() => parseWalletTransactionsQuery({ limit: "101" })).toThrow();
  });
});
