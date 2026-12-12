// The deterministic strategy: find the gap after fees, size it inside the vault's limits.
import { withinBand } from "../vault.js";
import { booksDecision } from "./books.js";
import { maxInput, quote } from "./maths.js";
import {
  DEFAULT_CONFIG,
  type BookOrder,
  type Decision,
  type Fill,
  type Leg,
  type Limits,
  type Pool,
  type Snapshot,
  type Strategy,
  type StrategyConfig,
} from "./types.js";

const BPS = 10_000n;
/** ADA an order UTxO must keep. */
const ORDER_MIN_ADA = 2_000_000n;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const min = (...xs: bigint[]) => xs.reduce((m, x) => (x < m ? x : m));

// --- Paired-limit rule (spec/vault.md, Open rule 5) ----------------

/** Net per asset if every leg fills at exactly its limit; lovelace includes batcher fees. */
export function pairedNet(legs: readonly Leg[]): { ada: bigint; usd: bigint } {
  let ada = 0n;
  let usd = 0n;
  for (const l of legs) {
    ada -= l.batcherFee;
    if (l.direction === "adaToUsd") {
      ada -= l.offer;
      usd += l.minReceive;
    } else {
      usd -= l.offer;
      ada += l.minReceive;
    }
  }
  return { ada, usd };
}

/** Both assets non-negative, and one at least its minimum profit. */
export function pairedLimitHolds(legs: readonly Leg[], limits: Pick<Limits, "minProfitLovelace" | "minProfitToken">): boolean {
  const { ada, usd } = pairedNet(legs);
  return ada >= 0n && usd >= 0n && (ada >= limits.minProfitLovelace || usd >= limits.minProfitToken);
}

// --- F2: legs at the two batcher DEXes ----------------------------------------

type Plan = { legs: [Leg, Leg]; ada: bigint; usd: bigint };

/** Integer ternary search for the maximum of a unimodal function. */
function argmax(lo: bigint, hi: bigint, f: (x: bigint) => bigint): bigint {
  while (hi - lo > 2n) {
    const m1 = lo + (hi - lo) / 3n;
    const m2 = hi - (hi - lo) / 3n;
    if (f(m1) < f(m2)) lo = m1 + 1n;
    else hi = m2;
  }
  let best = lo;
  for (let x = lo + 1n; x <= hi; x++) if (f(x) > f(best)) best = x;
  return best;
}

function planPair(buy: Pool, sell: Pool, s: Snapshot, l: Limits, c: StrategyConfig, windowEnd: bigint): Plan | null {
  const fBuy = c.batcherFee[buy.venue];
  const fSell = c.batcherFee[sell.venue];
  if (fBuy > l.maxBatcherFee || fSell > l.maxBatcherFee) return null;
  const fixed = fBuy + fSell + c.orderDeposit[buy.venue] + c.orderDeposit[sell.venue];
  const xMax = min(l.maxLegLovelace - fixed, s.vault.ada - c.keepLovelace - fixed, maxInput(buy, "adaToUsd"));
  if (xMax < 1n) return null;
  const yCap = min(s.vault.usd, l.maxLegToken, maxInput(sell, "usdToAda"));

  const build = (x: bigint): Plan => {
    const m1 = (quote(buy, "adaToUsd", x) * (BPS - c.slippageBps)) / BPS;
    const y = min(m1, yCap);
    const m2 = (quote(sell, "usdToAda", y) * (BPS - c.slippageBps)) / BPS;
    const legs: [Leg, Leg] = [
      { venue: buy.venue, direction: "adaToUsd", offer: x, minReceive: m1, batcherFee: fBuy, expiry: windowEnd },
      { venue: sell.venue, direction: "usdToAda", offer: y, minReceive: m2, batcherFee: fSell, expiry: windowEnd },
    ];
    return { legs, ...pairedNet(legs) };
  };
  const best = build(argmax(1n, xMax, (x) => build(x).ada));
  // The vault refuses a limit outside its band around the pool's output for the leg's size.
  const [a, b] = best.legs;
  const inBand =
    withinBand(a.minReceive, quote(buy, "adaToUsd", a.offer), l.maxPriceDeviationBps) &&
    withinBand(b.minReceive, quote(sell, "usdToAda", b.offer), l.maxPriceDeviationBps);
  return inBand && pairedLimitHolds(best.legs, l) ? best : null;
}

export function planOpen(s: Snapshot, l: Limits, c: StrategyConfig = DEFAULT_CONFIG): Decision {
  const { minswap, sundae, vault } = s;
  if (!minswap || !sundae) return { kind: "none", reason: "a pool is missing from the snapshot" };
  if (l.maxLegsPerWindow < 2n) return { kind: "none", reason: "max_legs_per_window leaves no room for a pair" };
  const span = min(c.windowMs, l.maxWindowMs - c.validityMs);
  if (span <= 0n) return { kind: "none", reason: "max_window_ms leaves no room for a window" };
  const windowEnd = s.now + span;

  const plans = [planPair(sundae, minswap, s, l, c, windowEnd), planPair(minswap, sundae, s, l, c, windowEnd)].filter(
    (p): p is Plan => p !== null,
  );
  if (plans.length === 0) return { kind: "none", reason: gapNote(minswap, sundae, c) };
  const best = plans.reduce((a, b) => (b.ada > a.ada ? b : a));

  const lossLeft = lossBudgetLeft(s, l);
  const feeAtRisk = best.legs[0].batcherFee + best.legs[1].batcherFee;
  if (feeAtRisk > lossLeft) {
    return { kind: "none", reason: `gap found but batcher fees ${feeAtRisk} exceed the loss budget left ${lossLeft}` };
  }
  const [a, b] = best.legs;
  return {
    kind: "open",
    reason: `buy tUSD at ${a.venue}, sell at ${b.venue}; ${a.offer} lovelace in, paired limits net ${best.ada} lovelace / ${best.usd} tUSD`,
    legs: best.legs,
    windowEnd,
    guaranteedAda: best.ada,
    guaranteedUsd: best.usd,
  };
}

/** Why no window pays: the best spot gap against the fixed costs. */
function gapNote(m: Pool, d: Pool, c: StrategyConfig): string {
  const probe = 1_000_000n;
  const viaD = (quote(m, "usdToAda", quote(d, "adaToUsd", probe)) * 1_000n) / probe;
  const viaM = (quote(d, "usdToAda", quote(m, "adaToUsd", probe)) * 1_000n) / probe;
  const costs = c.batcherFee.minswap + c.batcherFee.sundae;
  return `no profitable window: round trip per 1 ADA returns ${viaD / 1000n}.${String(viaD % 1000n).padStart(3, "0")} (sundae then minswap) or ${viaM / 1000n}.${String(viaM % 1000n).padStart(3, "0")} (minswap then sundae) ADA before ${costs} lovelace of batcher fees`;
}

export function lossBudgetLeft(s: Snapshot, l: Limits): bigint {
  const loss = s.vault.periodEnd > s.now ? s.vault.periodLoss : 0n;
  const left = l.maxLossPerPeriod - loss;
  return left > 0n ? left : 0n;
}

// --- F1: two order_book orders in one transaction -----------------------------

type F1Plan = { fills: [Fill, Fill]; asset: "ada" | "usd"; profit: bigint; value: bigint };

/** Largest `x` with `floor(x*n/d) <= cap`. */
const maxForOutput = (cap: bigint, n: bigint, d: bigint) => ((cap + 1n) * d - 1n) / n;

/** Buy ADA from `o1` at its ask and sell it to `o2` at its bid: profit in tUSD. */
function viaAda(o1: BookOrder, o2: BookOrder): F1Plan | null {
  const avail = o1.ada - ORDER_MIN_ADA;
  if (avail <= 0n) return null;
  const a = min(avail, maxForOutput(o2.usd, o2.bidNum, o2.bidDen));
  if (a <= 0n) return null;
  const pay = ceilDiv(a * o1.askNum, o1.askDen);
  const recv = (a * o2.bidNum) / o2.bidDen;
  if (recv <= pay) return null;
  const profit = recv - pay;
  return {
    fills: [
      { order: o1.ref, ada: a, usd: pay, side: "buyAda" },
      { order: o2.ref, ada: a, usd: recv, side: "sellAda" },
    ],
    asset: "usd",
    profit,
    value: (profit * o2.bidDen) / o2.bidNum,
  };
}

/** Sell ADA to `o1` at its bid for tUSD, buy ADA back from `o2` at its ask: profit in ADA. */
function viaUsd(o1: BookOrder, o2: BookOrder): F1Plan | null {
  const avail = o2.ada - ORDER_MIN_ADA;
  if (avail <= 0n) return null;
  const b = min(o1.usd, maxForOutput(avail, o2.askDen, o2.askNum));
  if (b <= 0n) return null;
  const give = ceilDiv(b * o1.bidDen, o1.bidNum);
  const got = (b * o2.askDen) / o2.askNum;
  if (got <= give) return null;
  const profit = got - give;
  return {
    fills: [
      { order: o1.ref, ada: give, usd: b, side: "sellAda" },
      { order: o2.ref, ada: got, usd: b, side: "buyAda" },
    ],
    asset: "ada",
    profit,
    value: profit,
  };
}

export function planArbitrage(s: Snapshot, l: Limits): Decision {
  let best: F1Plan | null = null;
  for (const o1 of s.orders) {
    for (const o2 of s.orders) {
      if (o1.ref.txHash === o2.ref.txHash && o1.ref.index === o2.ref.index) continue;
      for (const p of [viaAda(o1, o2), viaUsd(o1, o2)]) {
        if (!p) continue;
        const ok = p.asset === "ada" ? p.profit >= l.minProfitLovelace : p.profit >= l.minProfitToken;
        if (ok && (!best || p.value > best.value)) best = p;
      }
    }
  }
  if (!best) return { kind: "none", reason: `no crossed pair among ${s.orders.length} orders` };
  const [f1, f2] = best.fills;
  return {
    kind: "arbitrage",
    reason: `${f1.side} at ${f1.order.txHash.slice(0, 8)}#${f1.order.index}, ${f2.side} at ${f2.order.txHash.slice(0, 8)}#${f2.order.index}; profit ${best.profit} ${best.asset === "ada" ? "lovelace" : "raw tUSD"}`,
    fills: best.fills,
    profitAsset: best.asset,
    profit: best.profit,
  };
}

// --- Strategy -----------------------------------------------------------------

export class DeterministicStrategy implements Strategy {
  constructor(private readonly config: StrategyConfig = DEFAULT_CONFIG) {}

  decide(s: Snapshot, l: Limits): Decision {
    const books = booksDecision(s.vault, s.now);
    if (books) return books;
    if (l.paused) return { kind: "none", reason: "vault is paused" };
    if (s.now < s.vault.haltedUntil) return { kind: "none", reason: `halted until ${s.vault.haltedUntil}` };

    const f1 = planArbitrage(s, l);
    if (f1.kind === "arbitrage") return f1;

    if (s.now < s.vault.tradeAfter) return { kind: "none", reason: `withdrawal window until ${s.vault.tradeAfter}; ${f1.reason}` };
    const f2 = planOpen(s, l, this.config);
    return f2.kind === "none" ? { kind: "none", reason: `${f1.reason}; ${f2.reason}` } : f2;
  }
}
