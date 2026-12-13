import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { recordCycle } from "../story/cycle";
import { LATEST, SIM_SALES } from "../story/record";
import { GAP_13_DEC, replaySteps, trackSteps } from "./Cockpit";
import { gains, ReplayTrack, series } from "./ReplayTrack";

const log = readFileSync(new URL("../../../off-chain/agent-decisions.jsonl", import.meta.url), "utf8");
const cycle = recordCycle(log)!;
const steps = replaySteps(cycle);
const latest = recordCycle(readFileSync(new URL("../../../off-chain/agent-preprod-live.jsonl", import.meta.url), "utf8"), LATEST)!;
const steps13 = replaySteps(latest, GAP_13_DEC);

describe("the hero's replay of 13 Dec", () => {
  it("plays the trades in the order they happened: arbitrage, then the paired trade", () => {
    expect(steps13.map((s) => s.cue.label)).toEqual(["Vault at rest", "Arbitrage", "Orders out", "Both fill", "Settled"]);
    expect(steps13[1]!.title).toBe("Order-book arbitrage: +9.60 ADA");
    expect(steps13[4]!.title).toBe("Settled: +12.06 ADA, +0.50 tUSD");
  });

  it("shows each trade's gain on the sparkline, from the data", () => {
    const g = gains(trackSteps(steps13));
    expect(g[1]).toEqual({ lovelace: 9_600_000n, token: 0n });
    expect(g[4]).toEqual({ lovelace: 12_055_672n, token: 502_513n });
    expect([g[0], g[2], g[3]]).toEqual([null, null, null]);
    expect(series(trackSteps(steps13))[0]).toEqual({ lovelace: 19_868_485_215n, token: 9_373_165_044n });
  });

  it("says who made the price gap, with the simulator's transactions, on the open", () => {
    expect(steps13[2]!.note).toMatch(/simulator/);
    expect(steps13[2]!.txs.map((t) => t.hash)).toEqual([LATEST.open, ...SIM_SALES.map((s) => s.hash)]);
    expect(steps13.filter((s) => s.note)).toHaveLength(1);
  });
});

describe("replay progress (11 Dec, paired trade first)", () => {
  it("draws the sparkline from the steps' core values", () => {
    expect(series(trackSteps(steps))).toEqual(steps.map((s) => s.core));
  });

  it("shows the gains at the settle and the arbitrage, from the data", () => {
    const g = gains(trackSteps(steps));
    const v = cycle.vault;
    expect(g[3]).toEqual({ lovelace: v.afterF2.lovelace - v.beforeF2.lovelace, token: v.afterF2.token - v.beforeF2.token });
    expect(g[4]).toEqual({ lovelace: v.afterF1.lovelace - v.afterF2.lovelace, token: v.afterF1.token - v.afterF2.token });
    expect([g[0], g[1], g[2]]).toEqual([null, null, null]);
  });

  it("jumps to a segment's step when it is clicked", () => {
    const onStep = vi.fn();
    const el = ReplayTrack({ steps: trackSteps(steps), step: 0, playing: true, ms: steps.map(() => 4000), onStep }) as ReactElement<{ children: ReactElement<{ onClick: () => void }>[] }>;
    el.props.children[3]!.props.onClick();
    expect(onStep).toHaveBeenCalledWith(3);
  });
});
