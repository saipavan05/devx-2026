import { describe, expect, it } from "vitest";
import { plainReason } from "./Activity";

describe("plainReason", () => {
  it("says lovelace as ADA and epoch milliseconds as a UTC time", () => {
    expect(plainReason("profit 9600000 lovelace")).toBe("profit 9.60 ADA");
    expect(plainReason("window open until 1797014109963")).toBe("window open until 11 Dec 2026, 18:35 UTC");
    expect(plainReason("buy tUSD at sundae, sell at minswap")).toBe("buy tUSD at sundae, sell at minswap");
  });
});
