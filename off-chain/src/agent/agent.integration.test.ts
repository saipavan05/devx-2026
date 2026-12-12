import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { config as loadDotenv } from "dotenv";
import { deserializeDatum, type MeshWallet, type UTxO } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "../contract.js";
import type { HandoffVault } from "../handoff.js";
import { waitUntil } from "../node.js";
import { chainTime } from "../settings.js";
import { DevnetRun } from "../scripts/devnet-run.js";
import { chainFromEnv, ChainVaultSource } from "./config.js";
import { ChainExecutor, walletFromEnv } from "./executor.js";
import { tick, type Deps } from "./run.js";
import { DeterministicStrategy } from "./strategy.js";
import type { MarketSource } from "./sources.js";
import type { Decision, RawUtxo } from "./types.js";

// The agent against a Yaci devnet: one loop iteration takes two crossed
// order_book orders; then one window of paired legs at two devnet Minswap
// deployments, filled by their batcher and merged by the next iteration. The
// second deployment stands behind the agent's "sundae" route, since SundaeSwap
// has no devnet deployment. Runs only when INDEXER_URL is set.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

(canRun ? describe : describe.skip)("Trading agent on a Yaci devnet", () => {
  const run = new DevnetRun(indexerUrl, (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim(), { attacks: false });
  let vault: HandoffVault;
  let deps: Deps;
  let executor: ChainExecutor;
  let agentWallet: MeshWallet;
  const logPath = join(mkdtempSync(join(tmpdir(), "agent-")), "decisions.jsonl");
  const logged = () =>
    readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { decision: Decision; txHash?: string; error?: string });

  /** Market with no pools; the order book is read from the vault's order_book address. */
  const market = (): MarketSource => ({
    utxosWithAsset: async () => [],
    utxosAtScript: async () =>
      (await vault.fetchBookOrders()).map(
        (u: UTxO): RawUtxo => ({
          ref: { txHash: u.input.txHash, index: u.input.outputIndex },
          address: u.output.address,
          lovelace: BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity),
          assets: u.output.amount
            .filter((a) => a.unit !== "lovelace")
            .map((a) => ({ policy: a.unit.slice(0, 56), name: a.unit.slice(56), quantity: BigInt(a.quantity) })),
          datum: deserializeDatum(u.output.plutusData!),
          spent: false,
        }),
      ),
  });

  beforeAll(async () => {
    await run.setup();
    await run.placeCrossingOrders();
    // The agent wallet comes from a mnemonic in an env var, as run.ts reads it.
    const chain = await chainFromEnv();
    process.env.AGENT_MNEMONIC_ENV = "AGENT_TEST_MNEMONIC";
    process.env.AGENT_TEST_MNEMONIC = run.agent.words.join(" ");
    agentWallet = await walletFromEnv(chain);
    vault = run.vault.as(agentWallet);
    executor = new ChainExecutor(vault, run.provider, run.agent.keyHash, {
      minswap: { address: run.dexA.scripts.orderAddress, lpAsset: run.lpA, cancelSpend: (u) => run.dexA.ownerCancelSpend(u) },
      sundae: { address: run.dexB.scripts.orderAddress, lpAsset: run.lpB, cancelSpend: (u) => run.dexB.ownerCancelSpend(u) },
    });
    deps = { market: market(), vault: new ChainVaultSource(vault), strategy: new DeterministicStrategy(), executor, logPath, dryRun: false, tusd: run.tusd };
  }, 900_000);

  it("one iteration arbitrages the crossed orders and logs the tx hash", async () => {
    const before = await vault.fetchState();
    await tick(deps);
    const entry = logged().at(-1)!;
    expect(entry.error).toBeUndefined();
    expect(entry.decision.kind).toBe("arbitrage");
    expect(entry.txHash).toMatch(/^[0-9a-f]{64}$/);
    const after = await vault.fetchState();
    expect(after.a > before.a || after.u > before.u).toBe(true);
    expect(after.a).toBeGreaterThanOrEqual(before.a);
    expect(after.u).toBeGreaterThanOrEqual(before.u);
    expect(after.state).toEqual(before.state);
  }, 600_000);

  it("a window of in-band legs at the two venues opens, the batcher fills it, the next iteration merges", async () => {
    await waitUntil(run.provider, Number((await vault.fetchState()).state.tradeAfter) + 1_000);
    const [a, b] = await run.pair(40n * 1_000_000n);
    const windowEnd = BigInt(await chainTime(run.provider)) + 25_000n;
    const open: Decision = {
      kind: "open",
      reason: "test window",
      windowEnd,
      guaranteedAda: 0n,
      guaranteedUsd: 0n,
      legs: [
        { venue: "minswap", direction: "adaToUsd", offer: a.amount, minReceive: a.minimumReceive, batcherFee: a.batcherFee, expiry: windowEnd },
        { venue: "sundae", direction: "usdToAda", offer: b.amount, minReceive: b.minimumReceive, batcherFee: b.batcherFee, expiry: windowEnd },
      ],
    };
    const hash = await executor.execute(open);
    const s = await vault.fetchState();
    expect(s.state.pending).toBe(2n);
    expect(s.state.window?.windowEnd).toBe(windowEnd);

    const legs = await run.legsOf(hash);
    await run.batch(run.dexA, legs.a);
    await run.batch(run.dexB, legs.b);

    await tick(deps);
    const entry = logged().at(-1)!;
    expect(entry.error).toBeUndefined();
    expect(entry.decision.kind).toBe("merge");
    expect(entry.txHash).toMatch(/^[0-9a-f]{64}$/);
    const closed = await vault.fetchState();
    expect(closed.state.pending).toBe(0n);
    expect(closed.state.window).toBeNull();
    expect(closed.state.periodLoss).toBe(0n);
  }, 600_000);
});
