import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { chainTime } from "./settings.js";
import { ATTACKS } from "./scripts/attacks.js";
import { DevnetRun, minswapPoolRef } from "./scripts/devnet-run.js";
import { poolPrice, windowResult } from "./vault.js";

// The vault's life on a local Yaci devnet, against two private Minswap V2
// deployments (venues A and B, with a price gap) whose only batcher is the
// operator's key. Feature 1 takes two crossing outside orders on the order
// book in one transaction; feature 2 places paired limit legs at A and B, has
// them executed or cancelled, and closes the books. Between the honest steps
// the attacks in scripts/attacks.ts are tried, and each one must fail script
// evaluation while the transaction is built.
//
// Runs only when a devnet is up (INDEXER_URL) and the blueprint is bundled.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;

(canRun ? describe : describe.skip)("Handoff Protocol on a Yaci devnet", () => {
  const run = new DevnetRun(indexerUrl, adminUrl);

  it("launches Settings, tUSD, two Minswap pools and the vault, approves the venues by governance, takes the first deposit", async () => {
    await run.setup();
    expect(Number((await run.settings.fetch()).raw.fields?.[1]?.constructor)).toBe(1); // no proposal pending
    const s = await run.vault.fetchState();
    // 1 000 ADA of shares, plus the management fee a stranger charged.
    expect(s.state.shares).toBeGreaterThan(1_000n * ADA);
    expect(s.u).toBe(500n * ADA);
    expect(s.state.lastFeeTime).toBeGreaterThan(0n);
  }, 900_000);

  it("feature 1: takes two crossing outside orders at a profit in one transaction", async () => {
    const before = await run.vault.fetchState();
    await run.feature1();
    const after = await run.vault.fetchState();
    expect(after.a - before.a).toBe(2_500_000n);
    expect(after.u).toBe(before.u);
    expect(after.state).toEqual(before.state);
  }, 600_000);

  it("feature 2: paired legs at A and B fill, merge, and close the books with a profit", async () => {
    const before = await run.vault.fetchState();
    const priceA = poolPrice((await minswapPoolRef(run.dexA, run.tusd)).pool);
    const { openTx, legs } = await run.window1();
    expect(openTx).toMatch(/^[0-9a-f]{64}$/);
    const s = await run.vault.fetchState();
    expect(s.state.pending).toBe(0n);
    expect(s.state.window).toBeNull();
    expect(s.state.periodLoss).toBe(0n);
    // Leg B returned at least its limit: the window gains its paired-limit profit or more.
    const result = windowResult(
      { startLovelace: before.a, startToken: before.u, priceNum: priceA.num, priceDen: priceA.den, windowEnd: 0n },
      s.a,
      s.u,
    );
    expect(result).toBeGreaterThanOrEqual(legs[1].minimumReceive - legs[0].amount - 4n * ADA);
    expect(s.state.tradeAfter).toBeGreaterThan(BigInt(await chainTime(run.provider)));
    console.log(`[feature 2] both legs filled; books closed, result +${result} lovelace at A's price`);
  }, 600_000);

  it("feature 2: a leg left out past the window is cancelled by anyone, which reopens withdrawals", async () => {
    const before = await run.vault.fetchState();
    const { legB } = await run.window2();
    const s = await run.vault.fetchState();
    expect(s.state.pending).toBe(0n);
    expect(s.state.window).toBeNull();
    // Leg A paid 20 ADA and its fee for tUSD; leg B came back whole.
    expect(s.u).toBeGreaterThan(before.u);
    expect(BigInt(legB.output.amount.find((x) => x.unit === "lovelace")!.quantity)).toBeGreaterThan(0n);
    await run.submit(await run.vault.withdraw(10n * ADA));
    expect((await run.vault.fetchState()).state.shares).toBe(s.state.shares - 10n * ADA);
  }, 600_000);

  it("pause: the agent stops, depositors may still leave", async () => {
    await run.paused();
    const before = await run.vault.fetchState();
    await run.submit(await run.vault.withdraw(10n * ADA));
    expect((await run.vault.fetchState()).state.shares).toBe(before.state.shares - 10n * ADA);
    await run.unpause();
  }, 600_000);

  it("a window opened after a price push is valued at the lower price, and its loss halts trading", async () => {
    await run.window3();
    const s = await run.vault.fetchState();
    expect(s.state.periodLoss).toBeGreaterThan(5n * ADA);
    expect(s.state.haltedUntil).toBe(s.state.periodEnd);
    console.log(`[feature 2] period loss ${s.state.periodLoss} lovelace > budget: halted until ${s.state.haltedUntil}`);
    await run.halted();
    // Withdrawals stay open: the operator leaves with every share.
    await run.submit(await run.vault.withdraw(s.state.shares));
    expect((await run.vault.fetchState()).state.shares).toBe(0n);
  }, 600_000);

  it("every attack in the shared list was tried and refused by a script", () => {
    expect(run.rec.attempts.map((a) => a.id).sort()).toEqual(ATTACKS.map((a) => a.id).sort());
  });
});
