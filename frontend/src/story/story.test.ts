import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cycleFrom, logExtras, recordCycle, slotTime, type ChainTx } from "./cycle";
import { parseLimits } from "./bits";
import { CYCLE } from "./record";

const log = readFileSync(resolve(__dirname, "../../../off-chain/agent-decisions.jsonl"), "utf8");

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

  it("parses the deployment's limits", () => {
    const raw = JSON.parse(readFileSync(resolve(__dirname, "../../../deployments/preprod.json"), "utf8"));
    expect(parseLimits(raw)?.maxLegLovelace).toBe(200_000_000n);
    expect(parseLimits({})).toBeNull();
  });
});
