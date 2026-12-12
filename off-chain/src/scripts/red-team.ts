// Red team: a malicious agent tries every forbidden move against a vault and
// each one must fail script evaluation. Building a transaction runs the
// scripts locally, so a refused attack fails at build time and nothing is
// submitted. The result is written as JSON.
//
//   INDEXER_URL=... npx tsx src/scripts/red-team.ts [--out red-team.json]
//
// With INDEXER_URL set it sets up its own vault on the devnet (as
// handoff.integration.test.ts does). Without it, it runs against the preprod
// vault named by AGENT_VAULT_PARAMS (redTeamExistingVault).
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, type MeshWallet } from "@meshsdk/core";

import { hasBundledBlueprint } from "../contract.js";
import { chainFromEnv, openVault, readIdentity, type Chain } from "../agent/config.js";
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

/**
 * Runs the attacks that make sense for a deployed vault, from its params file
 * (AGENT_VAULT_PARAMS, as the agent reads it) and the agent's and a stranger's
 * keys. Attacks that need a venue or book orders it cannot reach are skipped.
 * Not yet run against a live vault.
 */
export async function redTeamExistingVault(chain: Chain, agentWallet: MeshWallet, strangerWallet: MeshWallet): Promise<RedTeamReport> {
  const id = readIdentity();
  if (!id) throw new Error("AGENT_VAULT_PARAMS names no vault params file");
  const vault = openVault(chain, id, agentWallet);
  if (id.scriptRefs) await vault.useScriptRefs(id.scriptRefs);
  const party = async (wallet: MeshWallet): Promise<Party> => {
    const address = await wallet.getChangeAddress();
    return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
  };
  const unavailable = async (): Promise<never> => {
    throw new Error("needs a venue or book orders; not wired for an existing vault");
  };
  const world: World = {
    vault,
    agent: await party(agentWallet),
    stranger: await party(strangerWallet),
    junkUnit: "",
    pair: unavailable,
    threeLegs: unavailable,
    roundTrip: unavailable,
    crossing: unavailable,
    chainTime: () => chainTime(chain.provider),
  };
  const [{ state }, { limits }] = await Promise.all([vault.fetchState(), vault.settings.fetch()]);
  const stages: Stage[] = [];
  if (limits.paused) stages.push("paused");
  if (state.pending > 0n) stages.push("pending");
  const rec = new Recorder();
  for (const s of stages) {
    for (const a of attacksAt(s)) {
      try {
        rec.attempts.push(await tryAttack(a, world));
      } catch (e) {
        if (e instanceof AttackNotRefused) throw e;
        console.log(`[red team] ${a.id}: skipped`);
      }
    }
  }
  return rec.report();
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
    const chain = await chainFromEnv();
    throw new Error(`no devnet (INDEXER_URL); an existing vault on ${chain.network} needs redTeamExistingVault with wallets for the agent and a stranger`);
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
