import { describe, expect, it } from "vitest";
import { cardanoscanTx, checkDeposit, parseAda, tokenForDeposit, withdrawBlocker } from "./tx";

const ADA = 1_000_000n;
const pool = { a: 10_000n * ADA, u: 5_100n * ADA };

describe("deposit ratio", () => {
  it("takes tUSD in the pool's ratio, rounded up", () => {
    expect(tokenForDeposit(pool, 1_000n * ADA)).toBe(510n * ADA);
    expect(tokenForDeposit({ a: 3n, u: 1n }, 4n)).toBe(2n);
    expect(tokenForDeposit({ a: 0n, u: 0n }, 5n)).toBe(0n);
  });
  it("mints shares the vault accepts, never more than either side allows", () => {
    const r = checkDeposit(1_000n * ADA, pool, 200n * ADA, 1_000n * ADA, 20_000n * ADA);
    expect(r).toEqual({ ok: true, du: 510n * ADA, shares: 20n * ADA });
  });
  it("refuses below the minimum, above the cap, and empty input", () => {
    expect(checkDeposit(999n * ADA, pool, 1n, 1_000n * ADA, 20_000n * ADA).ok).toBe(false);
    expect(checkDeposit(999n * ADA, pool, 1n, 1_000n * ADA, 20_000n * ADA)).toMatchObject({ why: "The minimum deposit is 1,000 ADA." });
    expect(checkDeposit(10_001n * ADA, pool, 1n, 1_000n * ADA, 15_000n * ADA).ok).toBe(false);
    expect(checkDeposit(null, pool, 1n, 1_000n * ADA, 20_000n * ADA).ok).toBe(false);
  });
  it("refuses a first deposit under 1 ADA even without a minimum", () => {
    expect(checkDeposit(999_999n, { a: 2n * ADA, u: 0n }, 0n, 0n, 20_000n * ADA).ok).toBe(false);
    expect(checkDeposit(ADA, { a: 2n * ADA, u: 0n }, 0n, 0n, 20_000n * ADA)).toEqual({ ok: true, du: 0n, shares: ADA });
  });
  it("lets a withdrawal take every share or leave at least one (1,000,000 units)", () => {
    expect(withdrawBlocker(100n * ADA, 100n * ADA)).toBeNull();
    expect(withdrawBlocker(99n * ADA, 100n * ADA)).toBeNull();
    expect(withdrawBlocker(99n * ADA + 1n, 100n * ADA)).toMatch(/leave at least 1.00 outstanding/);
    expect(withdrawBlocker(100n * ADA + 1n, 100n * ADA)).toMatch(/More than/);
    expect(withdrawBlocker(0n, 100n * ADA)).not.toBeNull();
  });
  it("parses ADA to lovelace", () => {
    expect(parseAda("1000")).toBe(1_000n * ADA);
    expect(parseAda("1.5")).toBe(1_500_000n);
    expect(parseAda("1.1234567")).toBeNull();
    expect(parseAda("x")).toBeNull();
  });
  it("links preprod cardanoscan", () => {
    expect(cardanoscanTx("ab")).toBe("https://preprod.cardanoscan.io/transaction/ab");
  });
});
