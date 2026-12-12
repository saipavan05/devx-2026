import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, DEFAULT_VAULT } from "./config.js";
import { constantProductOut, quote } from "./maths.js";
import { fromKoios, parseBookOrders, parseMinswapPool, parseSundaePool, type KoiosUtxo } from "./parse.js";
import { DeterministicStrategy, pairedLimitHolds, pairedNet, planArbitrage, planOpen } from "./strategy.js";
import { DEFAULT_CONFIG, type Leg, type Limits, type Snapshot } from "./types.js";
import { withinBand } from "../vault.js";

const load = (name: string) =>
  (JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as KoiosUtxo[]).map(fromKoios);

const minswap = parseMinswapPool(load("minswap-pool-utxos.json"))!;
const sundae = parseSundaePool(load("sundae-pool-utxos.json"))!;
const orders = parseBookOrders(load("orders-synthetic.json"));
const NOW = 1_800_000_000_000n;
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({ now: NOW, vault: DEFAULT_VAULT, minswap, sundae, orders: [], ...over });
const lim = (over: Partial<Limits> = {}): Limits => ({ ...DEFAULT_LIMITS, ...over });
/** Cheap batchers and a low profit floor: the preprod gap is real but thin (Minswap's 1% fee and depth). */
const cheap = { ...DEFAULT_CONFIG, batcherFee: { minswap: 10_000n, sundae: 10_000n } };
const easy = lim({ maxLegLovelace: 60_000_000n, minProfitLovelace: 20_000n });

describe("swap maths", () => {
  it("matches the recorded preprod swaps", () => {
    expect(quote(sundae, "adaToUsd", 2_000_000n)).toBe(1_054_700n);
    expect(constantProductOut(30_000_000n, 15_000_000n, 2_000_000n, 100n)).toBe(928_705n);
  });
  it("returns 0 when the constant-sum pool cannot pay", () => {
    expect(quote(sundae, "adaToUsd", 40_000_000n)).toBe(0n);
  });
});

describe("paired-limit rule", () => {
  const leg = (direction: Leg["direction"], offer: bigint, minReceive: bigint, fee = 0n): Leg => ({
    venue: "sundae", direction, offer, minReceive, batcherFee: fee, expiry: 0n,
  });
  it("sums per asset, fees in lovelace", () => {
    const legs = [leg("adaToUsd", 10_000_000n, 5_000_000n, 100n), leg("usdToAda", 5_000_000n, 10_500_000n, 100n)];
    expect(pairedNet(legs)).toEqual({ ada: 499_800n, usd: 0n });
  });
  it("needs both assets non-negative and one at the minimum profit", () => {
    const m = { minProfitLovelace: 400_000n, minProfitToken: 1n << 60n };
    expect(pairedLimitHolds([leg("adaToUsd", 10_000_000n, 5_000_000n), leg("usdToAda", 5_000_000n, 10_400_000n)], m)).toBe(true);
    expect(pairedLimitHolds([leg("adaToUsd", 10_000_000n, 5_000_000n), leg("usdToAda", 5_000_000n, 10_399_999n)], m)).toBe(false);
    // profit in ADA but tUSD goes negative
    expect(pairedLimitHolds([leg("adaToUsd", 10_000_000n, 4_000_000n), leg("usdToAda", 5_000_000n, 12_000_000n)], m)).toBe(false);
  });
});

describe("F2 sizing", () => {
  it("opens a window whose legs satisfy the rule and the caps", () => {
    const d = planOpen(snap(), easy, cheap);
    if (d.kind !== "open") throw new Error(d.reason);
    const [buy, sell] = d.legs;
    expect([buy.venue, sell.venue]).toEqual(["sundae", "minswap"]);
    expect(pairedLimitHolds(d.legs, easy)).toBe(true);
    expect(d.guaranteedAda).toBeGreaterThanOrEqual(easy.minProfitLovelace);
    expect(d.guaranteedUsd).toBeGreaterThanOrEqual(0n);
    expect(sell.offer).toBeLessThanOrEqual(buy.minReceive); // sells only what the first leg is sure to deliver
    expect(buy.offer + buy.batcherFee + sell.batcherFee).toBeLessThanOrEqual(60_000_000n);
    expect(sell.offer).toBeLessThanOrEqual(DEFAULT_VAULT.usd);
    expect(d.windowEnd).toBe(NOW + DEFAULT_CONFIG.windowMs);
  });

  it("is optimal on its integer grid (no neighbouring size beats it)", () => {
    const d = planOpen(snap(), easy, cheap);
    if (d.kind !== "open") throw new Error(d.reason);
    const net = (x: bigint) => {
      const m1 = (quote(sundae, "adaToUsd", x) * 9_950n) / 10_000n;
      const y = m1 < DEFAULT_VAULT.usd ? m1 : DEFAULT_VAULT.usd;
      return (quote(minswap, "usdToAda", y) * 9_950n) / 10_000n - x - 20_000n;
    };
    const x = d.legs[0].offer;
    expect(net(x)).toBe(d.guaranteedAda);
    for (const dx of [-1_000n, -1n, 1n, 1_000n]) expect(net(x + dx)).toBeLessThanOrEqual(net(x));
  });

  it("respects the tUSD cap and inventory", () => {
    const d = planOpen(snap(), { ...easy, maxLegToken: 1_000_000n }, cheap);
    if (d.kind !== "open") throw new Error(d.reason);
    expect(d.legs[1].offer).toBeLessThanOrEqual(1_000_000n);
  });

  it("stays out when the real batcher fees eat the gap, and says why", () => {
    const d = planOpen(snap(), lim(), DEFAULT_CONFIG);
    expect(d.kind).toBe("none");
    expect(d.reason).toMatch(/round trip/);
  });

  it("keeps every limit inside the vault's price band, and stays out when the band is tighter than its slippage", () => {
    const d = planOpen(snap(), easy, cheap);
    if (d.kind !== "open") throw new Error(d.reason);
    const [buy, sell] = d.legs;
    expect(withinBand(buy.minReceive, quote(sundae, "adaToUsd", buy.offer), easy.maxPriceDeviationBps)).toBe(true);
    expect(withinBand(sell.minReceive, quote(minswap, "usdToAda", sell.offer), easy.maxPriceDeviationBps)).toBe(true);
    expect(planOpen(snap(), { ...easy, maxPriceDeviationBps: 40n }, cheap).kind).toBe("none");
  });

  it("needs room for two legs in a window", () => {
    expect(planOpen(snap(), { ...easy, maxLegsPerWindow: 1n }, cheap).reason).toMatch(/max_legs_per_window/);
  });

  it("refuses when a batcher fee is above the Settings maximum or the loss budget is spent", () => {
    expect(planOpen(snap(), { ...easy, maxBatcherFee: 5_000n }, cheap).kind).toBe("none");
    const spent = snap({ vault: { ...DEFAULT_VAULT, periodEnd: NOW + 1000n, periodLoss: 5_000_000n } });
    expect(planOpen(spent, easy, cheap).kind).toBe("none");
  });
});

describe("F1 arbitrage", () => {
  it("finds the crossed pair and sizes it to the smaller order", () => {
    const d = planArbitrage(snap({ orders }), DEFAULT_LIMITS);
    if (d.kind !== "arbitrage") throw new Error(d.reason);
    // buy 20 ADA (all but the 2 ADA minimum) at 0.50, sell at 0.60: 10 tUSD in, 12 out
    expect(d.profitAsset).toBe("usd");
    expect(d.profit).toBe(2_000_000n);
    expect(d.fills[0]).toMatchObject({ side: "buyAda", ada: 20_000_000n, usd: 10_000_000n });
    expect(d.fills[1]).toMatchObject({ side: "sellAda", ada: 20_000_000n, usd: 12_000_000n });
  });
  it("needs the minimum profit and a real cross", () => {
    expect(planArbitrage(snap({ orders }), lim({ minProfitToken: 3_000_000n, minProfitLovelace: 4_000_000n })).kind).toBe("none");
    expect(planArbitrage(snap({ orders: [orders[0]!] }), DEFAULT_LIMITS).kind).toBe("none");
  });
});

describe("DeterministicStrategy", () => {
  const s = new DeterministicStrategy(cheap);
  const big = easy;
  it("prefers F1 over F2", () => {
    expect(s.decide(snap({ orders }), big).kind).toBe("arbitrage");
  });
  it("opens F2 when only the pools differ", () => {
    expect(s.decide(snap(), big).kind).toBe("open");
  });
  it("waits when paused, halted, or inside the withdrawal window", () => {
    expect(s.decide(snap(), lim({ paused: true })).reason).toMatch(/paused/);
    expect(s.decide(snap({ vault: { ...DEFAULT_VAULT, haltedUntil: NOW + 1n } }), big).reason).toMatch(/halted/);
    const w = s.decide(snap({ vault: { ...DEFAULT_VAULT, tradeAfter: NOW + 1n } }), big);
    expect(w.kind).toBe("none");
    expect(w.reason).toMatch(/withdrawal window/);
  });
  it("lets F1 run during the withdrawal window", () => {
    expect(s.decide(snap({ orders, vault: { ...DEFAULT_VAULT, tradeAfter: NOW + 1n } }), big).kind).toBe("arbitrage");
  });
});
