// Agent loop: npx tsx src/agent/run.ts [--once] [--dry-run]
import { chainFromEnv, ChainVaultSource, EnvVaultSource, openVault, readIdentity, type VaultSource } from "./config.js";
import { ChainExecutor, routesFromEnv, walletFromEnv, type Executor } from "./executor.js";
import { appendLog, summarise } from "./log.js";
import { readSnapshot, sourceFromEnv, type MarketSource } from "./sources.js";
import { DeterministicStrategy } from "./strategy.js";
import type { Strategy } from "./types.js";

export type Deps = {
  market: MarketSource;
  vault: VaultSource;
  strategy: Strategy;
  executor: Executor;
  logPath?: string;
  dryRun: boolean;
  /** The tUSD token when it is not the preprod one (a devnet). */
  tusd?: { policy: string; name: string };
  now?: () => bigint;
};

/** One tick: read, decide, log, and (unless dry-run) execute. */
export async function tick(d: Deps) {
  const now = d.now ? d.now() : BigInt(Date.now());
  const { vault, limits } = await d.vault.read(now);
  const snapshot = await readSnapshot(d.market, vault, now, process.env.ORDER_BOOK_HASH || undefined, d.tusd);
  const decision = d.strategy.decide(snapshot, limits);
  const entry = { ts: new Date(Number(now)).toISOString(), snapshot: summarise(snapshot), decision, reason: decision.reason, dryRun: d.dryRun };
  if (d.dryRun || decision.kind === "none") return appendLog(d.logPath, entry);
  try {
    appendLog(d.logPath, { ...entry, txHash: await d.executor.execute(decision) });
  } catch (e) {
    appendLog(d.logPath, { ...entry, error: e instanceof Error ? e.message : String(e) });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const id = readIdentity();
  let vault: VaultSource = new EnvVaultSource();
  let executor: Executor = { execute: async () => { throw new Error("no vault: set AGENT_VAULT_PARAMS"); } };
  if (id) {
    const chain = await chainFromEnv();
    // Dry-run needs no wallet; a live run does.
    const wallet = dryRun ? undefined : await walletFromEnv(chain);
    const v = openVault(chain, id, wallet);
    if (id.scriptRefs) await v.useScriptRefs(id.scriptRefs);
    vault = new ChainVaultSource(v);
    if (wallet) {
      const keyHash = ChainExecutor.keyHashOf(await wallet.getChangeAddress());
      executor = new ChainExecutor(v, chain.provider, keyHash, routesFromEnv());
    }
  }
  const deps: Deps = {
    market: sourceFromEnv(),
    vault,
    strategy: new DeterministicStrategy(),
    executor,
    logPath: process.env.AGENT_LOG || "agent-decisions.jsonl",
    dryRun,
  };
  const every = Number(process.env.AGENT_TICK_MS || 20_000);
  for (;;) {
    try {
      await tick(deps);
    } catch (e) {
      console.error("tick failed:", e instanceof Error ? e.message : e);
      if (args.includes("--once")) process.exitCode = 1;
    }
    if (args.includes("--once")) return;
    await new Promise((r) => setTimeout(r, every));
  }
}

import { fileURLToPath } from "node:url";
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
