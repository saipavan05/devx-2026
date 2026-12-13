// Geometry for the price map: what a venue's pool pays for a leg of each size,
// the band the vault script allows around it, and where a leg's limit sits.
// The pool arithmetic is the off-chain library's own `poolOut`; this file only
// samples it and turns base units into chart coordinates. No chain reads here.
import { poolOut, type Pool } from "devx-2026-off-chain";
import type { Leg, SnapshotPools } from "./sources";

const BPS = 10_000n;
const UNIT = 1_000_000; // base units per ADA and per tUSD

export type VenueId = "minswap" | "sundae";
export const VENUE_NAME: Record<VenueId, string> = { minswap: "Minswap V2", sundae: "SundaeSwap v4" };

/** One side of one venue: `adaIn` sells ADA for tUSD, otherwise buys ADA with tUSD. */
export type Side = { venue: VenueId; adaIn: boolean };

/** A point on a side's curve: leg size in ADA, price in tUSD per ADA, and the band around it. */
export type CurvePoint = { x: number; y: number; lo: number; hi: number };

/**
 * The leg of `size` base units of the offered asset: what the pool pays for it,
 * expressed as a price in tUSD per ADA, with the ADA size of the leg.
 * Selling ADA: size is ADA in, price = tUSD out / ADA in.
 * Buying ADA: size is tUSD in, price = tUSD in / ADA out.
 */
export function legAt(pool: Pool, adaIn: boolean, size: bigint): { ada: bigint; out: bigint; x: number; y: number } | null {
  if (size <= 0n) return null;
  const out = poolOut(pool, adaIn, size);
  if (out <= 0n) return null;
  const ada = adaIn ? size : out;
  const tusd = adaIn ? out : size;
  return { ada, out, x: Number(ada) / UNIT, y: Number(tusd) / Number(ada) };
}

/**
 * The band of prices the vault accepts at a point. The rule bounds the leg's
 * minimum receive within `bps` of the pool's output: for a sale that bounds the
 * price directly; for a purchase the price is the inverse of the ADA received.
 */
export function bandAt(y: number, adaIn: boolean, bps: number): { lo: number; hi: number } {
  const b = bps / 10_000;
  return adaIn ? { lo: y * (1 - b), hi: y * (1 + b) } : { lo: y / (1 + b), hi: b < 1 ? y / (1 - b) : Infinity };
}

/**
 * `n` points of a side's curve from a small leg to `maxAda` ADA. Purchases are
 * sampled by tUSD offered, so their x spacing follows the curve.
 */
export function sampleSide(pool: Pool, adaIn: boolean, maxAda: number, bps: number, n = 48): CurvePoint[] {
  const pts: CurvePoint[] = [];
  const spot = legAt(pool, adaIn, BigInt(UNIT));
  if (!spot) return pts;
  // In the offered asset: ADA for a sale, tUSD for a purchase (sized by the spot price, overshooting a little).
  const maxOffer = adaIn ? maxAda : maxAda * spot.y * 1.06;
  for (let i = 0; i < n; i++) {
    const offer = BigInt(Math.max(1, Math.round(((i + 0.5) / n) * maxOffer * UNIT)));
    const p = legAt(pool, adaIn, offer);
    if (!p) continue;
    pts.push({ x: p.x, y: p.y, ...bandAt(p.y, adaIn, bps) });
  }
  return pts;
}

/** The ADA size at which a side reaches its cap: the ADA cap for sales, the tUSD cap's ADA out for purchases. */
export function capX(pool: Pool, adaIn: boolean, capLovelace: bigint, capToken: bigint): number | null {
  if (adaIn) return capLovelace > 0n ? Number(capLovelace) / UNIT : null;
  const p = legAt(pool, false, capToken);
  return p ? p.x : null;
}

/** Where a logged leg's limit sits: its size and price, the pool's price for that size, and the gap in percent. */
export function legPoint(pool: Pool, leg: Pick<Leg, "adaIn" | "offer" | "minReceive">): { x: number; y: number; poolY: number; gapPct: number } | null {
  if (leg.offer <= 0n || leg.minReceive <= 0n) return null;
  const expected = poolOut(pool, leg.adaIn, leg.offer);
  if (expected <= 0n) return null;
  const ada = leg.adaIn ? leg.offer : leg.minReceive;
  const tusd = leg.adaIn ? leg.minReceive : leg.offer;
  const poolAda = leg.adaIn ? leg.offer : expected;
  const poolTusd = leg.adaIn ? expected : leg.offer;
  // Gap of the limit against what the pool pays, on the received amount (the band's own measure), in hundredths of a percent.
  const gap = Number(((leg.minReceive - expected) * BPS * 100n) / expected) / 10_000;
  return { x: Number(ada) / UNIT, y: Number(tusd) / Number(ada), poolY: Number(poolTusd) / Number(poolAda), gapPct: gap };
}

/** Pools as the agent logged them, rebuilt into the library's Pool shape. */
export function poolsFromSnapshot(s: SnapshotPools, sundaeFeeBps: bigint | null): Partial<Record<VenueId, Pool>> {
  const out: Partial<Record<VenueId, Pool>> = {};
  if (s.minswap) out.minswap = { kind: "constantProduct", lovelace: s.minswap.lovelace, token: s.minswap.token, feeAdaIn: s.minswap.feeBps, feeTokenIn: s.minswap.feeBps };
  if (s.sundae && sundaeFeeBps !== null)
    out.sundae = { kind: "constantSum", lovelace: s.sundae.lovelace, token: s.sundae.token, priceNum: s.sundae.priceNum, priceDen: s.sundae.priceDen, feeBps: sundaeFeeBps };
  return out;
}

/**
 * The two sides worth drawing for live pools: sell ADA where a small sale pays
 * more, buy ADA at the other venue. With one venue readable, both of its sides.
 */
export function pairedSides(pools: Partial<Record<VenueId, Pool>>): Side[] {
  const m = pools.minswap;
  const s = pools.sundae;
  if (m && s) {
    const bm = legAt(m, true, BigInt(UNIT))?.y ?? 0;
    const bs = legAt(s, true, BigInt(UNIT))?.y ?? 0;
    const sell: VenueId = bs >= bm ? "sundae" : "minswap";
    return [
      { venue: sell, adaIn: true },
      { venue: sell === "sundae" ? "minswap" : "sundae", adaIn: false },
    ];
  }
  const only: VenueId | null = m ? "minswap" : s ? "sundae" : null;
  return only ? [{ venue: only, adaIn: true }, { venue: only, adaIn: false }] : [];
}

/** Round axis ticks covering [min, max] with about `count` steps of 1, 2, 2.5 or 5 times a power of ten. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min)) return [min];
  const raw = (max - min) / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** Decimal places that keep adjacent ticks distinct. */
export function tickDp(ticks: number[]): number {
  const step = ticks.length > 1 ? Math.abs(ticks[1]! - ticks[0]!) : 1;
  for (let dp = 0; dp < 6; dp++) if (Math.abs(Math.round(step * 10 ** dp) - step * 10 ** dp) < 1e-6) return dp;
  return 6;
}

/**
 * The leg whose ADA side is `ada` base units: a sale of that much ADA, or the
 * smallest purchase that receives at least that much (found by bisection on
 * the library's `poolOut`, which only grows with the offer).
 */
export function legForAda(pool: Pool, adaIn: boolean, ada: bigint): ReturnType<typeof legAt> {
  if (adaIn) return legAt(pool, true, ada);
  if (ada <= 0n || ada >= pool.lovelace) return null;
  let lo = 1n;
  let hi = 1n;
  while (poolOut(pool, false, hi) < ada) {
    hi *= 2n;
    if (hi > 1n << 80n) return null;
  }
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    if (poolOut(pool, false, mid) >= ada) hi = mid;
    else lo = mid + 1n;
  }
  return legAt(pool, false, hi);
}
