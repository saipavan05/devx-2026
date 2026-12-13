import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cycleFrom, gains, logExtras, recordCycle, slotTime, totalGains, type ChainTx } from "./cycle";
import { parseLimits } from "./bits";
import { CYCLE, LATEST } from "./record";

const log = readFileSync(resolve(__dirname, "../../../off-chain/agent-decisions.jsonl"), "utf8");
const liveLog = readFileSync(resolve(__dirname, "../../../off-chain/agent-preprod-live.jsonl"), "utf8");

describe("story readers", () => {
  it("reads the open's expiry and the arbitrage fills from the final run's log", () => {
    const x = logExtras(log);
    expect(x.openExpiry).toBe(1797014109963);
    expect(x.lastDecision).toBe(Date.parse("2026-12-11T18:45:22.990Z"));
    expect(x.fills.map((f) => f.side)).toEqual(["sellAda", "buyAda"]);
    expect(x.fills[0]).toMatchObject({ ada: 38_400_000n, usd: 19_200_000n });
  });

  it("converts a preprod slot to time", () => {
    // The Open was in slot 141330321, logged as decided at 18:25:09Z.
    expect(new Date(slotTime(141330321)).toISOString()).toBe("2026-12-11T18:25:21.000Z");
  });

  it("builds the cycle from transaction outputs", () => {
    const d = { vaultAddress: "V", vaultPolicy: "aa", tokenPolicy: "tt", tokenName: "55", settingsPolicy: "", settingsTokenName: "", venueAddresses: [] };
    const state = (a: string, u: string) => ({ address: "V", amount: [{ unit: "lovelace", quantity: a }, { unit: "tt55", quantity: u }, { unit: "aa7661756c74", quantity: "1" }] });
    const ord = (addr: string, a: string, u: string) => ({ address: addr, amount: [{ unit: "lovelace", quantity: a }, { unit: "tt55", quantity: u }, { unit: "aa4f5244", quantity: "1" }] });
    const tx = (hash: string, outputs: ChainTx["outputs"]): ChainTx => ({ hash, block: 1, time: 0, outputs });
    const c = cycleFrom(
      d,
      { minswap: "M", sundae: "S" },
      {
        before: tx(CYCLE.before, [state("1002000000", "480437484")]),
        open: tx(CYCLE.open, [state("804139725", "380437489"), ord("S", "193860275", "0"), ord("M", "4000000", "99999995")]),
        sundae: tx(CYCLE.returns.sundae, [ord("V", "2000000", "100502508")]),
        minswap: tx(CYCLE.returns.minswap, [ord("V", "203718396", "0")]),
        merge: tx(CYCLE.merge, [state("1009858121", "480939997")]),
        arbitrage: tx(CYCLE.arbitrage, [state("1019458121", "480939997")]),
      },
      log,
    );
    expect(c.vault.afterF2.lovelace - c.vault.beforeF2.lovelace).toBe(7_858_121n);
    expect(c.vault.beforeF1).toEqual(c.vault.afterF2);
    expect(c.legs.sundae?.lovelace).toBe(193_860_275n);
    expect(c.returned.minswap?.lovelace).toBe(203_718_396n);
    expect(c.open?.guaranteed?.ada).toBe(6_849_529n);
    expect(c.arbitrage?.profit?.amount).toBe(9_600_000n);
  });

  it("builds the same vault figures from the run record alone", () => {
    const c = recordCycle(log)!;
    expect(c.from).toBe("record");
    expect(c.vault.beforeF2).toEqual({ lovelace: 1_002_000_000n, token: 480_437_484n });
    expect(c.vault.during).toEqual({ lovelace: 804_139_725n, token: 380_437_489n });
    expect(c.vault.afterF2).toEqual({ lovelace: 1_009_858_121n, token: 480_939_997n });
    expect(c.vault.afterF1).toEqual({ lovelace: 1_019_458_121n, token: 480_939_997n });
    expect(c.tx.merge).toEqual({ hash: CYCLE.merge });
    expect(c.legs.sundae).toBeNull();
    expect(recordCycle("")).toBeNull();
  });

  it("reads the 13 Dec cycle, arbitrage first, from the live run's log", () => {
    const x = logExtras(liveLog, LATEST);
    expect(x.lastDecision).toBe(Date.parse("2026-12-13T12:22:14.830Z"));
    expect(x.openExpiry).toBe(1797165030966);
    expect(x.fills.map((f) => [f.side, f.ada, f.usd])).toEqual([
      ["sellAda", 38_400_000n, 19_200_000n],
      ["buyAda", 48_000_000n, 19_200_000n],
    ]);
    const c = recordCycle(liveLog, LATEST)!;
    expect(c).toMatchObject({ from: "record", day: "13 Dec 2026", arbFirst: true });
    expect(c.vault.beforeF1).toEqual({ lovelace: 19_868_485_215n, token: 9_373_165_044n });
    expect(c.vault.afterF1).toEqual({ lovelace: 19_878_085_215n, token: 9_373_165_044n });
    expect(c.vault.beforeF2).toEqual(c.vault.afterF1);
    expect(c.vault.during).toEqual({ lovelace: 19_680_224_930n, token: 9_273_165_044n });
    expect(c.vault.afterF2).toEqual(LATEST.settled);
    expect(c.open?.guaranteed?.ada).toBe(11_026_092n);
    expect(c.open?.legs.find((l) => l.venue === "sundae")?.offer).toBe(190_580_285n);
    expect(c.arbitrage?.profit?.amount).toBe(9_600_000n);
    expect(recordCycle(liveLog, { ...LATEST, settled: undefined })).toBeNull();
  });

  it("builds the 13 Dec cycle from its transactions' outputs", () => {
    // Outputs as read on preprod (vault state, order and return UTxOs only).
    const d = { vaultAddress: "V", vaultPolicy: "aa", tokenPolicy: "tt", tokenName: "55", settingsPolicy: "", settingsTokenName: "", venueAddresses: [] };
    const state = (a: string, u: string) => ({ address: "V", amount: [{ unit: "lovelace", quantity: a }, { unit: "tt55", quantity: u }, { unit: "aa7661756c74", quantity: "1" }] });
    const ord = (addr: string, a: string, u: string) => ({ address: addr, amount: [{ unit: "lovelace", quantity: a }, { unit: "tt55", quantity: u }, { unit: "aa4f5244", quantity: "1" }] });
    const tx = (hash: string, outputs: ChainTx["outputs"]): ChainTx => ({ hash, block: 1, time: 0, outputs });
    const c = cycleFrom(
      d,
      { minswap: "M", sundae: "S" },
      {
        before: tx(LATEST.before, [state("19868485215", "9373165044")]),
        arbitrage: tx(LATEST.arbitrage, [state("19878085215", "9373165044")]),
        open: tx(LATEST.open, [state("19680224930", "9273165044"), ord("S", "193860285", "0"), ord("M", "4000000", "100000000")]),
        sundae: tx(LATEST.returns.sundae, [ord("V", "2000000", "100502513")]),
        minswap: tx(LATEST.returns.minswap, [ord("V", "207915957", "0")]),
        merge: tx(LATEST.merge, [state("19890140887", "9373667557")]),
      },
      liveLog,
      LATEST,
    );
    expect(c.vault.afterF1.lovelace - c.vault.beforeF1.lovelace).toBe(9_600_000n);
    expect(c.vault.afterF2.lovelace - c.vault.beforeF2.lovelace).toBe(12_055_672n);
    expect(c.vault.afterF2.token - c.vault.beforeF2.token).toBe(502_513n);
    expect(c.vault.afterF2).toEqual(LATEST.settled);
    expect(c.legs.sundae?.lovelace).toBe(193_860_285n);
    expect(c.returned.minswap?.lovelace).toBe(207_915_957n);
  });

  it("parses the deployment's limits", () => {
    const raw = JSON.parse(readFileSync(resolve(__dirname, "../../../deployments/preprod.json"), "utf8"));
    expect(parseLimits(raw)?.maxLegLovelace).toBe(200_000_000n);
    expect(parseLimits({})).toBeNull();
  });
});

describe("gains", () => {
  it("adds each run's two trades, whichever came first, and the runs together", () => {
    const old = recordCycle(log)!;
    const last = recordCycle(liveLog, LATEST)!;
    expect(gains(old)).toEqual({
      paired: { lovelace: 7_858_121n, token: 502_513n },
      arbitrage: { lovelace: 9_600_000n, token: 0n },
      total: { lovelace: 17_458_121n, token: 502_513n },
    });
    expect(gains(last)).toEqual({
      paired: { lovelace: 12_055_672n, token: 502_513n },
      arbitrage: { lovelace: 9_600_000n, token: 0n },
      total: { lovelace: 21_655_672n, token: 502_513n },
    });
    expect(totalGains([last, old])).toEqual({ lovelace: 39_113_793n, token: 1_005_026n });
    expect(totalGains([last, null])).toBeNull();
  });
});
