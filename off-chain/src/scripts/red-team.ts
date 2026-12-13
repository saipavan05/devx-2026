// Red team: a malicious agent tries every forbidden move against a vault and
// each one must fail script evaluation. Building a transaction runs the
// scripts locally, so a refused attack fails at build time and nothing is
// submitted. The result is written as JSON.
//
//   INDEXER_URL=... npx tsx src/scripts/red-team.ts [--out red-team.json]
//
// With INDEXER_URL set it sets up its own vault on the devnet (as
// handoff.integration.test.ts does). Without it, it runs against the preprod
// vault named by AGENT_VAULT_PARAMS (redTeamExistingVault): the agent's wallet
// from AGENT_MNEMONIC_ENV, a stranger's from STRANGER_MNEMONIC_ENV, both in
// AGENT_ENV_FILE. `--merge` adds to an earlier report in --out.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, type MeshWallet, type UTxO } from "@meshsdk/core";

import { hasBundledBlueprint } from "../contract.js";
import { chainFromEnv, openVault, readIdentity, venuesFromDeployment, type Chain } from "../agent/config.js";
import { walletFromEnv } from "../agent/executor.js";
import { poolsFirst } from "../dex/pools.js";
import { sundaeLeg } from "../dex/sundae.js";
import type { MinswapLegSpec } from "../handoff.js";
import { loadOffChainEnv } from "../provider.js";
import { poolOut } from "../vault.js";
import { chainTime } from "../settings.js";
import { attacksAt, type Party, type Stage, type World } from "./attacks.js";
import { AttackNotRefused, Recorder, type RedTeamReport, runDevnet, tryAttack } from "./devnet-run.js";

export { AttackNotRefused, type RedTeamAttempt, type RedTeamReport, tryAttack } from "./devnet-run.js";

// --- Devnet ---------------------------------------------------------------------

/** Sets up its own Settings, tUSD, two Minswap pools and vault on the devnet, then walks the vault through every stage. */
export async function redTeamDevnet(indexerUrl: string, adminUrl: string): Promise<RedTeamReport> {
  return runDevnet(indexerUrl, adminUrl);
}

// --- An existing vault ----------------------------------------------------------

const ADA = 1_000_000n;
const BPS = 10_000n;

/** An attack that the vault did not refuse, or one this vault's state could not stage. */
export type RedTeamProblem = { id: string; stage: Stage; reason: string };
export type ExistingVaultReport = RedTeamReport & { network: string; vault: string; stages: Stage[]; skipped: RedTeamProblem[]; notRefused: RedTeamProblem[] };

/**
 * Runs, against a deployed vault, the attacks its present state can stage:
 * deposits and new legs while the books are closed, the arbitrage attacks
 * while crossing orders rest on its order book, the deposit, withdraw and
 * cancel attacks while legs are out, the merge attacks while returns wait.
 * Each attack is built and evaluated, never submitted. Run it at several
 * points of the vault's life and merge the reports.
 *
 * Legs: tUSD sold at Minswap and bought back at SundaeSwap with ADA, sized
 * four times the devnet's so the exposure attack crosses the preprod cap.
 * An honest pair is built first; if it does not pass, the leg attacks are
 * skipped, so a refusal always means the attack itself.
 */
export async function redTeamExistingVault(chain: Chain, agentWallet: MeshWallet, strangerWallet: MeshWallet): Promise<ExistingVaultReport> {
  const id = readIdentity();
  if (!id) throw new Error("AGENT_VAULT_PARAMS names no vault params file");
  if (!id.venues) throw new Error("the vault params file has no venues (use deployments/preprod.json)");
  const vault = openVault(chain, id, agentWallet);
  if (id.scriptRefs) await vault.useScriptRefs(id.scriptRefs);
  const token = { policy: id.vault.tokenPolicy, name: id.vault.tokenName };
  const venues = venuesFromDeployment(chain, id.venues, token, { ...process.env, AGENT_SUNDAE: "preprod" });
  const routes = venues.routes;
  // Pool reads, kept 15 s and retried: the provider at times lists no pool
  // UTxO for a moment, and each attack reads the pools several times.
  const steady = <T,>(read: () => Promise<T>) => {
    let kept: { at: number; value: T } | undefined;
    return async (): Promise<T> => {
      if (kept && Date.now() - kept.at < 15_000) return kept.value;
      for (let i = 0; ; i++) {
        try {
          kept = { at: Date.now(), value: await read() };
          return kept.value;
        } catch (e) {
          if (i >= 3) throw e;
          await new Promise((r) => setTimeout(r, 5_000));
        }
      }
    };
  };
  const pools = { minswap: steady(venues.pools.minswap!), sundae: steady(venues.pools.sundae!) };
  vault.usePools(poolsFirst(pools, "minswap"));
  const ms = routes.minswap!, sd = routes.sundae!;
  if (ms.kind === "sundae" || sd.kind !== "sundae") throw new Error("unexpected routes");
  const msFee = BigInt(id.venues.minswap.batcherFee);
  const party = async (wallet: MeshWallet): Promise<Party> => {
    const address = await wallet.getChangeAddress();
    return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
  };
  const quote = async (venue: "minswap" | "sundae", adaIn: boolean, amount: bigint) => poolOut((await pools[venue]!()).pool, adaIn, amount);
  const less = (x: bigint) => (x * 9_950n) / BPS;
  const msLeg = (adaIn: boolean, amount: bigint, minimumReceive: bigint): MinswapLegSpec => ({
    kind: "minswap", venueAddress: ms.address, lpAsset: ms.lpAsset, adaIn, amount, minimumReceive, batcherFee: msFee,
  });
  const sdLeg = (amount: bigint, minimumReceive: bigint) => ({ ...sundaeLeg({ adaIn: true, amount, minimumReceive }, sd.deployment), venueAddress: sd.address });
  // Sell at Minswap the tUSD that `4 * ada` buys at SundaeSwap; buy it back there.
  const pair = async (ada: bigint) => {
    const adaIn = 4n * ada;
    const got = less(await quote("sundae", true, adaIn));
    const back = less(await quote("minswap", false, got));
    return [msLeg(false, got, back), sdLeg(adaIn, got)];
  };
  // Leg attacks type their legs as Minswap ones; the Sundae leg is passed through untouched.
  const asLegs = (p: unknown) => p as MinswapLegSpec[];
  const unitsOf = async (w: MeshWallet) => (await w.getUtxos()).flatMap((u) => u.output.amount.map((a) => a.unit));
  const junkUnit = (await unitsOf(agentWallet)).find((u) => u !== "lovelace" && u !== token.policy + token.name) ?? "";
  const world: World = {
    vault,
    agent: await party(agentWallet),
    stranger: await party(strangerWallet),
    junkUnit,
    pair: async (ada) => asLegs(await pair(ada)),
    roundTrip: async (ada) => {
      const got = less(await quote("minswap", true, 4n * ada));
      return [msLeg(true, 4n * ada, got), msLeg(false, got, less(await quote("minswap", false, got)))];
    },
    threeLegs: async (ada) => {
      const [a, b] = await pair(ada);
      const half = b!.amount / 2n, rest = b!.amount - half;
      const min = async (x: bigint) => less(await quote("sundae", true, x));
      return asLegs([a, sdLeg(half, await min(half)), sdLeg(rest, await min(rest))]);
    },
    crossing: async () => {
      // x pays 0.5 tUSD per ADA or more and holds 10+ tUSD; y asks 0.4 or less and holds ADA to sell.
      // The prices are the four small ints that end the order datum (ask n/d, bid n/d).
      const prices = (o: UTxO) => {
        const m = /ff([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})d8[0-9a-f]*$/.exec(o.output.plutusData ?? "");
        const [an, ad, bn, bd] = m ? m.slice(1).map((h) => parseInt(h, 16)) : [0, 1, 0, 1];
        return { an: an!, ad: ad!, bn: bn!, bd: bd! };
      };
      const orders = await vault.fetchBookOrders();
      const x = orders.find((o) => o.output.amount.some((a) => a.unit === token.policy + token.name && BigInt(a.quantity) >= 10n * ADA) && prices(o).bn * 2 >= prices(o).bd);
      const y = orders.find((o) => o !== x && prices(o).an * 5 <= 2 * prices(o).ad && BigInt(o.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0) >= 14_500_000n);
      if (!x || !y) throw new Error("no crossing orders on the book");
      return { x, y };
    },
    chainTime: () => chainTime(chain.provider),
  };

  const [{ state }, { limits }, returns, orders] = await Promise.all([vault.fetchState(), vault.settings.fetch(), vault.fetchReturns(), vault.fetchBookOrders()]);
  const live = [...(await vault.fetchLegs(ms.address)).map((u) => [u, ms] as const), ...(await vault.fetchLegs(sd.address)).map((u) => [u, sd] as const)];
  const now = BigInt(await chainTime(chain.provider));
  const stages: Stage[] = [];
  const skipped: RedTeamProblem[] = [];
  if (limits.paused) stages.push("paused");
  if (state.haltedUntil > now) stages.push("halted");
  // Each stage runs only if the honest version of its move passes now, so a
  // refusal always means the attack itself.
  const honest = async (stage: Stage, move: () => Promise<unknown>) => {
    try {
      await move();
      stages.push(stage);
    } catch (e) {
      skipped.push({ id: stage, stage, reason: `the honest move does not pass, so its attacks would prove nothing: ${String(e).slice(0, 200)}` });
    }
  };
  if (!limits.paused && state.pending === 0n) {
    await honest("deposit", async () => {
      const { a, u } = await vault.fetchState();
      return vault.deposit(limits.minDepositLovelace, (limits.minDepositLovelace * u + a - 1n) / a);
    });
    if (orders.length >= 2) {
      await honest("arbitrage", async () => {
        const { x, y } = await world.crossing();
        return vault.arbitrage(world.agent.keyHash, [
          { order: x, dA: 10n * ADA, dU: -5n * ADA },
          { order: y, dA: -12_500_000n, dU: 5n * ADA },
        ]);
      });
    }
    // Open waits out the cool-down after the last close.
    for (let t = BigInt(await chainTime(chain.provider)); t <= state.tradeAfter; t = BigInt(await chainTime(chain.provider))) {
      console.log(`[red team] waiting for the cool-down to end (${Number(state.tradeAfter - t) / 1000} s)`);
      await new Promise((r) => setTimeout(r, 20_000));
    }
    try {
      await vault.open(world.agent.keyHash, await world.pair(40n * ADA));
      stages.push("legs");
    } catch (e) {
      skipped.push({ id: "legs", stage: "legs", reason: `an honest pair does not pass, so the leg attacks would prove nothing: ${String(e).slice(0, 200)}` });
    }
  }
  if (state.pending > 0n) {
    stages.push("open");
    if (live.length > 0) {
      const [u, route] = live[0]!;
      world.legSpend = await route.cancelSpend(u);
      stages.push("pending");
    }
    if (returns.length > 0) {
      world.returns = returns;
      stages.push("returned", "closing");
    }
  }

  const rec = new Recorder();
  const notRefused: RedTeamProblem[] = [];
  for (const s of stages) {
    for (const a of attacksAt(s)) {
      // Needs a price pushed just before Open (the devnet stages one). Without
      // it the Open price can be the lowest, and closing at it is an honest merge.
      if (a.id === "close-at-pushed-price") {
        skipped.push({ id: a.id, stage: s, reason: "needs a price push before Open, which a live run does not stage" });
        continue;
      }
      try {
        // A read can fail in passing (a pool UTxO replaced mid-build): one retry.
        const r = await tryAttack(a, world).catch(async (e) => {
          if (!(e instanceof AttackNotRefused) || !/not by the vault script/.test(e.message)) throw e;
          await new Promise((res) => setTimeout(res, 20_000));
          return tryAttack(a, world);
        });
        rec.attempts.push(r);
        console.log(`[red team] ${a.id}: refused (${r.reason.slice(0, 120)})`);
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        if (e instanceof AttackNotRefused) notRefused.push({ id: a.id, stage: s, reason });
        else skipped.push({ id: a.id, stage: s, reason: reason.split("\n")[0]!.slice(0, 200) });
        console.log(`[red team] ${a.id}: ${e instanceof AttackNotRefused ? "NOT REFUSED" : "skipped"}: ${reason.slice(0, 160)}`);
      }
    }
  }
  return { ...rec.report(), network: String(chain.network), vault: vault.scripts.vaultAddress, stages, skipped, notRefused };
}

// --- Entry ----------------------------------------------------------------------

async function main(): Promise<void> {
  for (const path of ["../.env", ".env.local", ".env"]) if (existsSync(path)) loadDotenv({ path, override: false });
  if (!hasBundledBlueprint()) throw new Error("no bundled blueprint; run npm run bundle-blueprint");
  const at = process.argv.indexOf("--out");
  const out = at >= 0 ? process.argv[at + 1]! : "red-team.json";
  const indexer = (process.env.INDEXER_URL ?? "").trim();
  let report: RedTeamReport;
  if (indexer) {
    report = await redTeamDevnet(indexer, (process.env.YACI_ADMIN_URL ?? "").trim() || "http://localhost:10000");
  } else {
    // An existing vault (AGENT_VAULT_PARAMS): the agent's wallet as the agent
    // runs it, and a stranger's from STRANGER_MNEMONIC_ENV in the same env file.
    loadOffChainEnv();
    const chain = await chainFromEnv();
    const stranger = process.env.STRANGER_MNEMONIC_ENV;
    if (!stranger) throw new Error("STRANGER_MNEMONIC_ENV must name the stranger's mnemonic variable");
    const live = await redTeamExistingVault(chain, await walletFromEnv(chain), await walletFromEnv(chain, { ...process.env, AGENT_MNEMONIC_ENV: stranger }));
    // --merge: add to the report of an earlier run (another stage of the vault's life).
    const prev = process.argv.includes("--merge") && existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as ExistingVaultReport) : null;
    const tried = (id: string) =>
      live.stages.includes(id as Stage) || [...live.attempts, ...live.notRefused, ...live.skipped].some((b) => b.id === id);
    const merged: ExistingVaultReport = prev
      ? {
          ...live,
          attempts: [...prev.attempts.filter((a) => !live.attempts.some((b) => b.id === a.id)), ...live.attempts],
          stages: [...new Set([...prev.stages, ...live.stages])],
          // An earlier problem stands unless this run tried the attack or ran its stage.
          skipped: [...prev.skipped.filter((a) => !tried(a.id)), ...live.skipped],
          notRefused: [...prev.notRefused.filter((a) => !tried(a.id)), ...live.notRefused],
        }
      : live;
    writeFileSync(out, JSON.stringify(merged, null, 2) + "\n");
    console.log(`[red team] this run: ${live.attempts.length} refused, ${live.notRefused.length} not refused, ${live.skipped.length} skipped (stages ${live.stages.join(", ")}); report in ${out}`);
    if (live.notRefused.length > 0) process.exitCode = 1;
    return;
  }
  writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
  console.log(`[red team] ${report.attempts.length} attacks, all refused; report in ${out}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
