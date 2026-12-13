import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { recordCycle } from "./cycle";
import { filmBeats } from "./film";
import { CYCLE } from "./record";

const log = readFileSync(resolve(__dirname, "../../../off-chain/agent-decisions.jsonl"), "utf8");

describe("trade film", () => {
  const c = recordCycle(log)!;
  const beats = filmBeats(c);
  const at = (id: string) => beats.find((b) => b.id === id)!;
  const figs = (id: string) => at(id).figs.map((f) => f.text);

  it("shows the record's vault figures and nothing else", () => {
    expect(figs("vault")).toEqual(["1,002.00 ADA", "480.44 tUSD"]);
    expect(at("vault").to).toEqual(c.vault.beforeF2);
    expect(at("out").to).toEqual(c.vault.during);
    expect(at("settle").to).toEqual(c.vault.afterF2);
    expect(at("gain").to).toEqual(c.vault.afterF1);
  });

  it("ends trade 1 at +7.86 ADA and +0.50 tUSD", () => {
    expect(figs("settle")).toEqual(["+7.86 ADA", "+0.50 tUSD"]);
    expect(c.vault.afterF2.lovelace - c.vault.beforeF2.lovelace).toBe(7_858_121n);
  });

  it("takes both crossing orders in one transaction for +9.60 ADA", () => {
    expect(figs("take")).toEqual(["Sells 38.40 ADA for 19.20 tUSD", "Buys 48.00 ADA for 19.20 tUSD"]);
    expect(at("book").tag).toBe("Posted by the team's market simulator");
    expect(figs("gain")[0]).toBe("+9.60 ADA");
    expect(at("gain").caption).toBe("The vault ends with +9.60 ADA");
    const sum = at("take").flows.reduce((m, f) => m + (f.asset === "ada" ? (f.to === "vault" ? f.amount : -f.amount) : 0n), 0n);
    expect(sum).toBe(c.vault.afterF1.lovelace - c.vault.afterF2.lovelace);
  });

  it("links every beat to a cycle transaction, and keeps captions short", () => {
    const known = new Set<string>([CYCLE.before, CYCLE.open, CYCLE.returns.sundae, CYCLE.returns.minswap, CYCLE.merge, CYCLE.arbitrage, ...c.fills.map((f) => f.order)]);
    for (const b of beats) {
      expect(b.links.length).toBeGreaterThan(0);
      for (const l of b.links) expect(known.has(l.hash)).toBe(true);
      const words = b.caption.split(/\s+/).length;
      expect(words).toBeGreaterThanOrEqual(3);
      expect(words).toBeLessThanOrEqual(7);
    }
  });
});
