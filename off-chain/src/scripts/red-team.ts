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
import {
  type BuiltTx,
  deserializeAddress,
  MeshWallet,
  mint,
  type NativeScript,
  output,
  resolveNativeScriptHash,
  stringToHex,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import { hasBundledBlueprint } from "../contract.js";
import { amountOut, MinswapDevnet } from "../dex/minswap-devnet.js";
import { type HandoffContext, HandoffVault, type MinswapLegSpec, mintTusd, placeBookOrder, RETURN_DATUMS, TUSD_NAME, VaultSettingsInstance } from "../handoff.js";
import { chainFromEnv, openVault, readIdentity, type Chain } from "../agent/config.js";
import { resolveNetwork, waitForTx, waitUntil } from "../node.js";
import { chainTime } from "../settings.js";
import { type AssetClass, minswapRule, type VaultSettings } from "../vault.js";
import { type Attack, attacksAt, type Party, type Stage, type World } from "./attacks.js";

/** One refused attack, as written to the JSON report. */
export type RedTeamAttempt = { id: string; attack: string; guardrail: string; failingScript: string; reason: string; ts: string };
export type RedTeamReport = { generatedAt: string; attempts: RedTeamAttempt[] };

const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** First useful line of a build error. */
function reasonOf(e: unknown): string {
  const text = e instanceof Error ? `${e.message} ${String((e as { cause?: unknown }).cause ?? "")}` : String(e);
  return text.split("\n").find((l) => l.trim() !== "")!.trim().slice(0, 300);
}

/** Thrown when an attack gets through, or fails for a reason other than a script. */
export class AttackNotRefused extends Error {}

/** Try one attack; it must fail in script evaluation. */
export async function tryAttack(a: Attack, w: World): Promise<RedTeamAttempt> {
  let message = "";
  try {
    await a.run(w);
  } catch (e) {
    message = e instanceof Error ? `${e.message} ${String((e as { cause?: unknown }).cause ?? "")}` : String(e);
    if (!/script|evaluat|validator|SCRIPT/i.test(message)) throw new AttackNotRefused(`${a.id}: refused, but not by a script: ${reasonOf(e)}`);
    return { id: a.id, attack: a.attack, guardrail: a.guardrail, failingScript: a.failingScript, reason: reasonOf(e), ts: new Date().toISOString() };
  }
  throw new AttackNotRefused(`${a.id}: ACCEPTED, the guardrail did not hold`);
}

/** Collects attempts and prints one line per attack. */
class Recorder {
  readonly attempts: RedTeamAttempt[] = [];
  async stage(stage: Stage, w: World): Promise<void> {
    for (const a of attacksAt(stage)) {
      const r = await tryAttack(a, w);
      this.attempts.push(r);
      console.log(`[red team] ${r.id}: refused (${r.guardrail}): ${r.reason.slice(0, 120)}`);
    }
  }
  report(): RedTeamReport {
    return { generatedAt: new Date().toISOString(), attempts: this.attempts };
  }
}

// --- Devnet ---------------------------------------------------------------------

/** Sets up its own Settings, tUSD, Minswap pool and vault on the devnet, then walks the vault through every stage. */
export async function redTeamDevnet(indexerUrl: string, adminUrl: string): Promise<RedTeamReport> {
  const rec = new Recorder();
  const provider = new YaciProvider(indexerUrl, adminUrl);
  const network = await resolveNetwork(
    { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
    provider,
  );
  type Actor = Party & { ctx: HandoffContext };

  const submit = async (built: BuiltTx) => {
    await built.sign();
    await built.submit();
    await waitForTx(provider, built.txHash);
    return built.txHash;
  };
  const actor = async (ada: string[]): Promise<Actor> => {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    for (const amount of ada) {
      // The faucet refuses overlapping top-ups, so retry each one.
      for (let i = 0; ; i++) {
        try {
          await provider.addressTopup(address, amount);
          break;
        } catch (e) {
          if (i >= 20) throw e;
          await wait(3000);
        }
      }
    }
    for (let i = 0; (await provider.fetchAddressUTxOs(address)).length < ada.length; i++) {
      if (i > 60) throw new Error("top-up not seen");
      await wait(1000);
    }
    return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash, ctx: { provider, network, wallet } };
  };

  console.log("[red team] funding actors");
  const op = await actor(["10", "10000", "10000"]); // tUSD, Settings, Minswap admin and batcher, depositor, fee recipient
  const agent = await actor(["10", "1000"]);
  const trader1 = await actor(["10", "1000"]);
  const trader2 = await actor(["10", "1000"]);
  const stranger = await actor(["10", "100"]);

  console.log("[red team] launching tUSD, Minswap pool, Settings and vault");
  const minted = await mintTusd(op.ctx, 1_000_000n * ADA);
  await submit(minted.built);
  const tusd: AssetClass = { policy: minted.policyId, name: TUSD_NAME };
  const tusdUnit = tusd.policy + tusd.name;
  await submit(
    await new TxBuilder({ network, provider }).build([output({ address: trader1.address, value: { lovelace: 5n * ADA, [tusdUnit]: 100n * ADA } })], { payer: op.wallet }),
  );
  // A token nobody listed, held by the agent.
  const junkPolicy: NativeScript = { type: "sig", keyHash: agent.keyHash };
  const junkUnit = resolveNativeScriptHash(junkPolicy) + stringToHex("JNK");
  await submit(await new TxBuilder({ network, provider }).build([mint.native({ script: junkPolicy, assets: { [stringToHex("JNK")]: 10n } })], { payer: agent.wallet }));

  const dex = await MinswapDevnet.deploy({ provider, network, networkId: 0 }, op.wallet);
  await submit(await dex.createPool(op.wallet, { assetB: tusd, amountA: 1_000n * ADA, amountB: 500n * ADA, feeNumerator: 30n }));
  const lp: AssetClass = { policy: dex.scripts.authenPolicy, name: dex.lpName(tusd) };

  const base: VaultSettings = {
    paused: false,
    agent: agent.keyHash,
    venues: [],
    allowedAssets: [{ policy: tusd.policy, names: [tusd.name] }],
    minProfitLovelace: ADA,
    minProfitToken: ADA,
    maxLegLovelace: 60n * ADA,
    maxLegToken: 60n * ADA,
    maxBatcherFee: 2_500_000n,
    maxWindowMs: 90_000n,
    withdrawWindowMs: 10_000n,
    periodMs: 86_400_000n,
    maxLossPerPeriod: ADA,
    depositCap: 10_000n * ADA,
    mgmtFeeBps: 200n,
    perfFeeBps: 2_000n,
    feeRecipient: op.address,
  };
  const launch = await VaultSettingsInstance.launch(op.ctx, base, 0);
  await submit(launch.built);
  const settings = launch.instance;
  const init = await HandoffVault.init(op.ctx, settings, tusd.policy);
  await submit(init.built);
  const vault = init.vault;
  await submit(await vault.registerStake());

  const govern = async (next: VaultSettings) => {
    const p = await settings.propose(next, 20_000);
    await submit(p.built);
    await waitUntil(provider, p.applyAfter + 1_000);
    await submit(await settings.apply());
  };
  // The Minswap venue needs the vault's hash in its rule, so it joins by a governed change.
  const live: VaultSettings = {
    ...base,
    venues: [
      {
        credential: { kind: "script", hash: dex.scripts.orderHash },
        venue: { kind: "minswapV2", rule: minswapRule(vault.scripts.vaultHash, vault.scripts.vaultAddress, lp), lpAsset: lp },
      },
    ],
  };
  await govern(live);
  await submit(await vault.deposit(300n * ADA, 150n * ADA));
  await submit((await vault.as(stranger.wallet).chargeFees()).built);

  // --- helpers of the honest flow
  const leg = (l: Pick<MinswapLegSpec, "adaIn" | "amount" | "minimumReceive"> & Partial<MinswapLegSpec>): MinswapLegSpec => ({
    venueAddress: dex.scripts.orderAddress,
    lpAsset: lp,
    batcherFee: 2n * ADA,
    maxTip: 300_000n,
    ...l,
  });
  const quote = async (amount: bigint) => {
    const { state } = await dex.fetchPool(tusd);
    return amountOut(state.reserveA, state.reserveB, amount, state.feeNumerator);
  };
  /** `ada` in for tUSD at the market, and that tUSD back for `ada` plus fees and 1 ADA. */
  const pair = async (ada: bigint, killableB = false) => {
    const got = await quote(ada);
    return [leg({ adaIn: true, amount: ada, minimumReceive: got }), leg({ adaIn: false, amount: got, minimumReceive: ada + 5n * ADA, killable: killableB })];
  };
  const legsOf = async (txHash: string) => (await vault.fetchLegs(dex.scripts.orderAddress)).filter((u) => u.input.txHash === txHash);
  const batch = async (order: UTxO) => submit((await dex.batchOne(op.wallet, order, { datums: RETURN_DATUMS, validForMs: 20_000 })).built);
  const crossing = async () => {
    const orders = await vault.fetchBookOrders();
    const x = orders.find((o) => o.output.amount.some((a) => a.unit === tusdUnit && BigInt(a.quantity) >= 10n * ADA))!;
    return { x, y: orders.find((o) => o !== x)! };
  };
  const tradeAfter = async () => Number((await vault.fetchState()).state.tradeAfter) + 1_000;
  const asAgent = vault.as(agent.wallet);
  const world: World = { vault, agent, stranger, junkUnit, pair: (ada) => pair(ada), crossing, chainTime: () => chainTime(provider) };

  // --- Feature 1: crossing book orders
  const book = (owner: string, askNum: bigint, askDen: bigint, bidNum: bigint, bidDen: bigint) => ({
    owner: { kind: "key" as const, hash: owner },
    assetA: { policy: "", name: "" },
    assetB: tusd,
    askNum, askDen, bidNum, bidDen,
    prevInput: null,
  });
  await submit(await placeBookOrder(trader1.ctx, vault.scripts.orderBookAddress, book(trader1.keyHash, 1n, 1n, 1n, 2n), { lovelace: 5n * ADA, [tusdUnit]: 20n * ADA }));
  await submit(await placeBookOrder(trader2.ctx, vault.scripts.orderBookAddress, book(trader2.keyHash, 2n, 5n, 1n, 3n), { lovelace: 50n * ADA }));
  await rec.stage("arbitrage", world);
  const { x, y } = await crossing();
  await submit(
    await asAgent.arbitrage(agent.keyHash, [
      { order: x, dA: 10n * ADA, dU: -5n * ADA },
      { order: y, dA: -12_500_000n, dU: 5n * ADA },
    ]),
  );

  // --- Feature 2: paired legs
  await rec.stage("legs", world);
  const [okA, okB] = await pair(40n * ADA);
  const opened = await asAgent.open(agent.keyHash, [okA!, okB!]);
  await submit(opened.built);
  await rec.stage("open", world);
  const isTusd = (l: UTxO) => l.output.amount.some((a) => a.unit === tusdUnit);
  const legs = await legsOf(opened.built.txHash);
  await batch(legs.find((l) => !isTusd(l))!);
  // An outside trader buys tUSD at the pool, lifting its price past leg B's limit.
  const lift = await dex.placeSwapOrder(trader2.wallet, { assetB: tusd, aToB: true, amountIn: 150n * ADA, minimumReceive: 1n });
  await submit(lift.built);
  await batch(await dex.fetchOrder({ txHash: lift.built.txHash, outputIndex: lift.built.outputs.find((o) => o.label === "order")!.outputIndex }));
  await batch(legs.find(isTusd)!);
  world.returns = await vault.fetchReturns();
  await rec.stage("returned", world);
  await submit(await vault.as(stranger.wallet).merge(world.returns));
  world.returns = undefined;

  // A leg left out past the window.
  await waitUntil(provider, await tradeAfter());
  const got = await quote(20n * ADA);
  const c = leg({ adaIn: true, amount: 20n * ADA, minimumReceive: got });
  const d = leg({ adaIn: false, amount: got, minimumReceive: 25n * ADA });
  const opened2 = await asAgent.open(agent.keyHash, [c, d], { windowMs: 30_000, validForMs: 20_000 });
  await submit(opened2.built);
  const legs2 = await legsOf(opened2.built.txHash);
  const legC = legs2.find((l) => !isTusd(l))!;
  const legD = legs2.find((l) => l !== legC)!;
  await batch(legC);
  await submit(await vault.as(stranger.wallet).merge());
  world.legSpend = await dex.ownerCancelSpend(legD);
  await rec.stage("pending", world);
  await waitUntil(provider, Number(opened2.windowEnd) + 2_000);
  await submit(await vault.as(stranger.wallet).cancel([world.legSpend], "after-window"));
  world.legSpend = undefined;

  // --- Paused
  await govern({ ...live, paused: true });
  await waitUntil(provider, await tradeAfter());
  await rec.stage("paused", world);
  await govern(live);

  // --- Halted: a killable leg loses the window more than the budget
  await waitUntil(provider, await tradeAfter());
  const [e, f] = await pair(20n * ADA, true);
  const opened3 = await asAgent.open(agent.keyHash, [e!, f!]);
  await submit(opened3.built);
  for (const l of await legsOf(opened3.built.txHash)) await batch(l);
  await submit(await vault.as(stranger.wallet).merge());
  await waitUntil(provider, await tradeAfter());
  await rec.stage("halted", world);
  return rec.report();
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
