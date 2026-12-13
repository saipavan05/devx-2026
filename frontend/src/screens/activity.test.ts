import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { groupRepeats, plainReason } from "./Activity";
import { parseDecisions, type Decision } from "../ui/sources";

describe("plainReason", () => {
  it("says lovelace as ADA and epoch milliseconds as a UTC time", () => {
    expect(plainReason("profit 9600000 lovelace")).toBe("profit 9.60 ADA");
    expect(plainReason("window open until 1797014109963")).toBe("window open until 11 Dec 2026, 18:35 UTC");
    expect(plainReason("buy tUSD at sundae, sell at minswap")).toBe("buy tUSD at sundae, sell at minswap");
  });
});

describe("groupRepeats", () => {
  const d = (ts: string, kind: string, reason: string, tx: string | null = null): Decision => ({ ts, kind, reason, tx, dryRun: false, error: null, legs: [], guaranteed: null, profit: null, vault: null, pools: { minswap: null, sundae: null } });

  it("folds the same no-trade decision, one after another, into one item", () => {
    const g = groupRepeats([d("t3", "none", "a"), d("t2", "none", "a"), d("t1", "none", "a"), d("t0", "arbitrage", "a", "h")]);
    expect(g.map((x) => [x.e.ts, x.n, x.from])).toEqual([["t3", 3, "t1"], ["t0", 1, "t0"]]);
  });

  it("keeps the 13 Dec declines, by reason, between the arbitrage and the open", () => {
    const text = readFileSync(resolve(__dirname, "../../../off-chain/agent-preprod-live.jsonl"), "utf8");
    const day = parseDecisions(text).entries.filter((e) => e.ts.startsWith("2026-12-13"));
    const g = groupRepeats(day.slice().reverse());
    expect(g.map((x) => [x.e.kind, x.n])).toEqual([
      ["merge", 1],
      ["none", 2],
      ["open", 1],
      ["none", 5],
      ["none", 6],
      ["arbitrage", 1],
    ]);
    expect(g[4].from).toBe("2026-12-13T12:16:47.378Z");
  });
});
