import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { actionOf, deploymentExtras, parseDecisions, redTeamExtras } from "./sources";

const live = `{"ts":"2026-12-11T17:44:49.667Z","snapshot":{"vault":{"ada":"1002000000","usd":"459881833"}},"decision":{"kind":"open","reason":"r","legs":[{"venue":"sundae","direction":"adaToUsd","offer":"190580285","minReceive":"100000000","batcherFee":"1280000"},{"venue":"minswap","direction":"usdToAda","offer":"100000000","minReceive":"209583009","batcherFee":"2000000"}],"guaranteedAda":"15722724","guaranteedUsd":"0"},"reason":"buy tUSD at sundae","dryRun":false,"txHash":"d1b0"}`;

describe("agent decision log", () => {
  it("reads the agent's own format", () => {
    const { entries, errors } = parseDecisions(live);
    expect(errors).toEqual([]);
    expect(entries[0]).toMatchObject({ kind: "open", reason: "buy tUSD at sundae", dryRun: false, tx: "d1b0", guaranteed: { ada: 15_722_724n, token: 0n } });
    expect(entries[0]!.legs).toEqual([
      { venue: "sundae", adaIn: true, offer: 190_580_285n, minReceive: 100_000_000n, batcherFee: 1_280_000n },
      { venue: "minswap", adaIn: false, offer: 100_000_000n, minReceive: 209_583_009n, batcherFee: 2_000_000n },
    ]);
  });
  it("reads arbitrage profit and errors", () => {
    const line = `{"ts":"t","decision":{"kind":"arbitrage","profitAsset":"ada","profit":"9600000"},"reason":"x","dryRun":false,"error":"not confirmed"}`;
    expect(parseDecisions(line).entries[0]).toMatchObject({ profit: { amount: 9_600_000n, asset: "ada" }, error: "not confirmed", tx: null });
  });
  it("still reads the plain {ts, decision, reason, tx} format", () => {
    const { entries } = parseDecisions(`{"ts":"t","decision":"hold","reason":"spread below threshold"}`);
    expect(entries[0]).toMatchObject({ kind: "hold", reason: "spread below threshold", tx: null });
  });
  it("reports bad lines with their numbers and keeps the rest", () => {
    const { entries, errors } = parseDecisions(`${live}\nnot json\n\n{"ts":1}`);
    expect(entries).toHaveLength(1);
    expect(errors.map((e) => e.split(":")[0])).toEqual(["line 2", "line 4"]);
  });
  it("reads every line of the agent's preprod log, the run record the page serves", () => {
    const path = resolve(__dirname, "../../../off-chain/agent-decisions.jsonl");
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return;
    }
    const { entries, errors } = parseDecisions(text);
    expect(errors).toEqual([]);
    expect(entries.length).toBe(text.trim().split("\n").length);
  });
});

describe("deployment extras", () => {
  it("reads venues, the first deposit and transactions; ignores bad hashes", () => {
    const x = deploymentExtras({
      venues: {
        minswap: { orderAddress: "addr_m", lpAsset: { policy: "aa", name: "bb" } },
        sundae: { orderAddress: "addr_s", poolNft: { policy: "cc", name: "dd" }, priceNum: "53", priceDen: "100", feeBps: "50" },
      },
      firstDeposit: { lovelace: "1000000000", token: "480437484", shares: "1000000000" },
      txs: { launch: "5a77c0b622fe6b5c6f2432064a9295707c1519a164107e1e3b86083a631722f3", bad: "xyz" },
      deployedAt: "2026-12-11T18:24:40.321Z",
    });
    expect(x.minswap).toEqual({ orderAddress: "addr_m", lpAsset: { policy: "aa", name: "bb" } });
    expect(x.sundae).toMatchObject({ priceNum: 53n, priceDen: 100n, feeBps: 50n });
    expect(x.firstDeposit).toEqual({ lovelace: 1_000_000_000n, token: 480_437_484n, shares: 1_000_000_000n });
    expect(x.txs.map((t) => t.name)).toEqual(["launch"]);
  });
  it("gives nulls, not guesses, for a file without them", () => {
    expect(deploymentExtras({ vaultAddress: "a" })).toMatchObject({ minswap: null, sundae: null, firstDeposit: null, txs: [] });
    expect(deploymentExtras(null).txs).toEqual([]);
  });
});

describe("red-team extras", () => {
  it("reads stages, skipped and not-refused lists", () => {
    const x = redTeamExtras(
      JSON.stringify({ attempts: [], network: "preprod", stages: ["open", 3], skipped: [{ id: "legs", stage: "legs", reason: "r" }], notRefused: [] }),
    );
    expect(x).toEqual({ network: "preprod", vault: null, stages: ["open"], skipped: [{ id: "legs", stage: "legs", reason: "r" }], notRefused: [] });
    expect(redTeamExtras("not json").stages).toEqual([]);
  });
  it("names the vault action from the failing script", () => {
    expect(actionOf("vault.spend(Deposit)")).toBe("Deposit");
    expect(actionOf("other")).toBe("other");
  });
});
