import { describe, expect, it } from "vitest";
import type { Pool } from "devx-2026-off-chain";
import { bandAt, capX, legAt, legForAda, legPoint, niceTicks, pairedSides, poolsFromSnapshot, sampleSide, tickDp } from "./curves";

// The pools in the agent's preprod log at its sent Open (2026-12-11 17:44).
const minswap: Pool = { kind: "constantProduct", lovelace: 9_779_837_052n, token: 4_497_569_393n, feeAdaIn: 100n, feeTokenIn: 100n };
const sundae: Pool = { kind: "constantSum", lovelace: 10_190_580_284n, token: 4_538_653_677n, priceNum: 53n, priceDen: 100n, feeBps: 50n };

describe("price for size", () => {
  it("prices a sale as tUSD out over ADA in, after the pool's fee", () => {
    const p = legAt(sundae, true, 100_000_000n)!;
    expect(p.x).toBe(100);
    expect(p.y).toBeCloseTo(0.53 * 0.995, 6);
  });
  it("prices a purchase as tUSD in over ADA out, worse with size on a constant-product pool", () => {
    const small = legAt(minswap, false, 1_000_000n)!;
    const big = legAt(minswap, false, 100_000_000n)!;
    expect(big.out).toBe(210_636_190n);
    expect(big.y).toBeGreaterThan(small.y);
  });
  it("finds the purchase that receives a given ADA amount", () => {
    const p = legForAda(minswap, false, 210_636_190n)!;
    expect(p.out).toBeGreaterThanOrEqual(210_636_190n);
    expect(legForAda(minswap, false, 210_636_190n)!.y).toBeCloseTo(legAt(minswap, false, 100_000_000n)!.y, 6);
    expect(legForAda(sundae, true, 100_000_000n)).toEqual(legAt(sundae, true, 100_000_000n));
  });
  it("gives no point for an empty leg", () => {
    expect(legAt(minswap, true, 0n)).toBeNull();
  });
});

describe("the band", () => {
  it("bounds a sale's price directly and a purchase's through the ADA received", () => {
    expect(bandAt(0.5, true, 300)).toEqual({ lo: 0.485, hi: 0.515 });
    const b = bandAt(0.5, false, 300);
    expect(b.lo).toBeCloseTo(0.5 / 1.03, 9);
    expect(b.hi).toBeCloseTo(0.5 / 0.97, 9);
  });
  it("samples a side with its band around every point", () => {
    const pts = sampleSide(minswap, true, 200, 300, 12);
    expect(pts).toHaveLength(12);
    for (const p of pts) expect(p.lo).toBeLessThan(p.y), expect(p.hi).toBeGreaterThan(p.y);
    // a constant-product sale pays less per ADA as it grows
    expect(pts[11]!.y).toBeLessThan(pts[0]!.y);
    expect(pts[11]!.x).toBeLessThanOrEqual(200);
  });
});

describe("caps and logged legs", () => {
  it("puts a sale's cap at the ADA cap and a purchase's at the ADA the tUSD cap buys", () => {
    expect(capX(sundae, true, 200_000_000n, 100_000_000n)).toBe(200);
    expect(capX(minswap, false, 200_000_000n, 100_000_000n)).toBeCloseTo(210.63619, 5);
  });
  it("measures the agent's sent legs against the pools it logged: both 0.50% under the pool", () => {
    const s = legPoint(sundae, { adaIn: true, offer: 190_580_285n, minReceive: 100_000_000n })!;
    const m = legPoint(minswap, { adaIn: false, offer: 100_000_000n, minReceive: 209_583_009n })!;
    expect(s.gapPct).toBeCloseTo(-0.5, 3);
    expect(m.gapPct).toBeCloseTo(-0.5, 3);
    expect(s.x).toBeCloseTo(190.580285, 6);
    expect(m.y).toBeCloseTo(100 / 209.583009, 9);
  });
});

describe("pools and sides", () => {
  it("rebuilds logged pools; Sundae needs the deployment's fee", () => {
    const snap = { minswap: { lovelace: 1n, token: 2n, feeBps: 100n }, sundae: { lovelace: 3n, token: 4n, priceNum: 53n, priceDen: 100n } };
    expect(Object.keys(poolsFromSnapshot(snap, 50n))).toEqual(["minswap", "sundae"]);
    expect(Object.keys(poolsFromSnapshot(snap, null))).toEqual(["minswap"]);
  });
  it("sells ADA where it is dearer and buys it at the other venue", () => {
    expect(pairedSides({ minswap, sundae })).toEqual([
      { venue: "sundae", adaIn: true },
      { venue: "minswap", adaIn: false },
    ]);
    expect(pairedSides({ minswap })).toEqual([
      { venue: "minswap", adaIn: true },
      { venue: "minswap", adaIn: false },
    ]);
    expect(pairedSides({})).toEqual([]);
  });
});

describe("axis ticks", () => {
  it("steps by 1, 2, 2.5 or 5 times a power of ten", () => {
    expect(niceTicks(0, 200, 4)).toEqual([0, 50, 100, 150, 200]);
    expect(niceTicks(0.471, 0.552, 4)).toEqual([0.475, 0.5, 0.525, 0.55]);
    expect(tickDp([0.48, 0.5])).toBe(2);
    expect(tickDp([0.525, 0.55])).toBe(3);
    expect(tickDp([0, 50])).toBe(0);
  });
});
