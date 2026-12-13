// Deploy the vault to preprod: Settings, Init, stake registration, both
// venues by a governed change, reference scripts, the first deposit. Writes
// deployments/preprod.json.
//
// Resumable: deployments/preprod.state.json records each transaction once
// signed, so a rerun waits for it (resubmitting the signed bytes) and never
// builds a step twice. If the vault script changed since the recorded Init,
// the run stops; `--fresh` sets the old state aside and deploys anew.
//
// Usage: npx tsx src/scripts/deploy.ts [--fresh]
// The wallet's mnemonic is the variable AGENT_MNEMONIC_ENV names, read from
// the environment or from the dotenv file AGENT_ENV_FILE.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  type Data,
  deserializeAddress,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  type NativeScript,
  output,
  scriptAddress,
  serializeAddressObj,
  serializeNativeScript,
  serializeRewardAddress,
  TxBuilder,
} from "@meshsdk/core";

import { LANGUAGE_VERSION } from "../contract.js";
import type { Deployment, OutRef } from "../deployment.js";
import { MINSWAP_PREPROD, minswapOrderScript } from "../dex/minswap.js";
import { minswapPool, poolsFirst, sundaePool } from "../dex/pools.js";
import { SUNDAE_PREPROD } from "../dex/sundae.js";
import { HandoffVault, type HandoffContext, type ScriptRefs, TUSD_NAME, VaultSettingsInstance } from "../handoff.js";
import { walletFromEnv } from "../agent/executor.js";
import { loadOffChainEnv, preprodProvider } from "../provider.js";
import { chainTime, type SettingsDeployment } from "../settings.js";
import { depositShares, minswapRule, sundaeRule, type VaultParams, type VaultSettings } from "../vault.js";

const ADA = 1_000_000n;
const TUSD = { policy: "2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b0", name: TUSD_NAME };
const FIRST_DEPOSIT = 1_000n * ADA;
const EXPLORER = "https://preprod.cardanoscan.io/transaction/";

const root = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const OUT = root("deployments/preprod.json");
const STATE = root("deployments/preprod.state.json");

type Step = { hash: string; signed?: string; confirmed?: boolean };
type State = {
  vaultHash?: string;
  settings?: SettingsDeployment;
  params?: VaultParams;
  applyAfter?: number;
  deposit?: { lovelace: string; token: string; shares: string };
  txs: Record<string, Step>;
};

// --- Settings at launch --------------------------------------------------------

function baseSettings(agent: string, feeRecipient: string): VaultSettings {
  return {
    paused: false,
    agent,
    venues: [],
    allowedAssets: [{ policy: TUSD.policy, names: [TUSD.name] }],
    minProfitLovelace: ADA,
    minProfitToken: ADA / 2n,
    maxLegLovelace: 200n * ADA,
    maxLegToken: 100n * ADA,
    maxBatcherFee: 2_500_000n,
    maxPriceDeviationBps: 300n,
    maxLegsPerWindow: 2n,
    maxWindowMs: 30n * 60_000n,
    withdrawWindowMs: 10n * 60_000n,
    periodMs: 24n * 3_600_000n,
    maxLossPerPeriod: 10n * ADA,
    depositCap: 20_000n * ADA,
    minDepositLovelace: FIRST_DEPOSIT,
    mgmtFeeBps: 200n,
    feeRecipient,
  };
}

// --- Bookkeeping -----------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

function log(line: string) {
  console.log(line);
  const file = process.env.DEPLOY_LOG;
  if (file) appendFileSync(file, `- ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC ${line}\n`);
}

async function waitTx(provider: IFetcher, hash: string, maxMs = 10 * 60_000) {
  for (const end = Date.now() + maxMs; Date.now() < end; await sleep(5000)) {
    try {
      await provider.fetchTxInfo(hash);
      if ((await provider.fetchUTxOs(hash)).length > 0) return;
    } catch {
      // not on chain yet
    }
  }
  throw new Error(`tx ${hash} not on chain after ${maxMs / 1000} s; drop its step from ${STATE} to rebuild it`);
}

// --- Main ------------------------------------------------------------------------

loadOffChainEnv();
const fresh = process.argv.includes("--fresh");
mkdirSync(root("deployments"), { recursive: true });
if (fresh && existsSync(STATE)) renameSync(STATE, STATE.replace(/\.json$/, `.${Date.now()}.json`));
const st: State = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { txs: {} };
const save = () => writeFileSync(STATE, json(st));

const { provider, kind } = preprodProvider();
const chain = { provider, network: "preprod" as const, networkId: 0 as const, devnet: false };
const wallet = await walletFromEnv(chain);
const ctx: HandoffContext = { provider, network: "preprod", wallet };
const address = await wallet.getChangeAddress();
const keyHash = deserializeAddress(address).pubKeyHash;
console.log(`provider: ${kind}; wallet ${address}`);

/** Build, sign, record, submit and confirm one step, unless it is already done. */
async function step(name: string, build: () => Promise<{ txHash: string; signedTx?: string; sign: () => Promise<unknown>; submit: () => Promise<unknown> }>) {
  const s = st.txs[name];
  if (s?.confirmed) return s.hash;
  if (s) {
    console.log(`${name}: resuming ${s.hash}`);
    if (s.signed) await (provider as ISubmitter).submitTx(s.signed).catch(() => undefined);
  } else {
    const built = await build();
    await built.sign();
    st.txs[name] = { hash: built.txHash, signed: built.signedTx };
    save();
    await built.submit();
    log(`deploy ${name}: submitted ${EXPLORER}${built.txHash}`);
  }
  const hash = st.txs[name]!.hash;
  await waitTx(provider, hash);
  st.txs[name] = { hash, confirmed: true };
  save();
  log(`deploy ${name}: confirmed ${hash}`);
  await sleep(12_000); // the wallet caches its UTxOs for 10 s
  return hash;
}

// 1. Settings, without venues: a venue's rule names the vault, which needs the Settings policy.
const base = baseSettings(keyHash, address);
await step("launch", async () => {
  const { built, instance } = await VaultSettingsInstance.launch(ctx, base, 0);
  st.settings = instance.deployment;
  return built;
});
const settings = new VaultSettingsInstance(ctx, st.settings!);

// 2. The vault.
await step("init", async () => {
  const { built, vault } = await HandoffVault.init(ctx, settings, TUSD.policy);
  st.params = vault.params;
  st.vaultHash = vault.scripts.vaultHash;
  return built;
});
const vault = new HandoffVault(ctx, st.params!, settings);
const { vaultHash, vaultAddress } = vault.scripts;
if (vaultHash !== st.vaultHash) {
  throw new Error(`the vault script changed since Init (${st.vaultHash} -> ${vaultHash}); rerun with --fresh to deploy it anew`);
}

// 3. Its stake credential (legacy certificate), for the withdraw handler a Sundae cancel runs.
await step("register", () => vault.registerStake());

// 4. Reference scripts, at an address nobody can spend from. The Minswap order
//    script is there for the vault to cancel its Minswap legs.
const locked = serializeNativeScript({ type: "any", scripts: [] } as NativeScript, undefined, 0).address;
const publish = (code: string, version: "V2" | "V3") => () =>
  new TxBuilder({ network: "preprod", provider }).build([output({ address: locked, value: {}, scriptRef: { code, version } })], { payer: wallet });
const ref = (h: string): OutRef => ({ txHash: h, outputIndex: 0 });
const scriptRefs: ScriptRefs = {
  vault: ref(await step("ref-vault", publish(vault.scripts.vaultScript, LANGUAGE_VERSION))),
  orderBook: ref(await step("ref-order-book", publish(vault.scripts.orderBookScript, LANGUAGE_VERSION))),
};
const minswapOrderRef = ref(await step("ref-minswap-order", publish(minswapOrderScript(), "V2")));
await vault.useScriptRefs(scriptRefs);

// 5. Both venues, by a governed change (apply delay 0). Legs sit at the venues'
//    order scripts with the vault's stake part. Sorted by credential: some
//    indexers hash a datum with its map keys sorted.
const withVaultStake = (hash: string) => serializeAddressObj(scriptAddress(hash, vaultHash, true), 0);
const minswapOrderAddress = withVaultStake(MINSWAP_PREPROD.orderHash);
const sundaeOrderAddress = withVaultStake(SUNDAE_PREPROD.orderHash);
const venues = [
  {
    credential: { kind: "script" as const, hash: MINSWAP_PREPROD.orderHash },
    venue: { kind: "minswapV2" as const, rule: minswapRule(vaultHash, vaultAddress, MINSWAP_PREPROD.lpAsset), lpAsset: MINSWAP_PREPROD.lpAsset },
  },
  {
    credential: { kind: "script" as const, hash: SUNDAE_PREPROD.orderHash },
    venue: {
      kind: "sundae" as const,
      rule: sundaeRule(vaultHash, vaultAddress, SUNDAE_PREPROD.config),
      swapModule: SUNDAE_PREPROD.swapModule,
      otherConstraints: [[SUNDAE_PREPROD.fairnessModule, mConStr0([])]] as [string, Data][],
      poolNft: SUNDAE_PREPROD.poolNft,
      ...SUNDAE_PREPROD.curve,
    },
  },
].sort((x, y) => (x.credential.hash < y.credential.hash ? -1 : 1));
const live: VaultSettings = { ...base, venues };
await step("propose", async () => {
  const p = await settings.propose(live);
  st.applyAfter = p.applyAfter;
  return p.built;
});
if (!st.txs.apply?.confirmed) while ((await chainTime(provider)) <= Number(st.applyAfter)) await sleep(5000);
await step("apply", () => settings.apply());

// 6. The first deposit: 1,000 ADA, and tUSD in the Minswap pool's ratio.
const token = { policy: TUSD.policy, name: TUSD.name };
const pools = {
  minswap: () => minswapPool(provider, MINSWAP_PREPROD.lpAsset, token),
  sundae: () => sundaePool(provider, SUNDAE_PREPROD.poolNft, token, SUNDAE_PREPROD.curve),
};
vault.usePools(poolsFirst(pools));
await step("deposit", async () => {
  const { pool } = await pools.minswap();
  const du = (FIRST_DEPOSIT * pool.token) / pool.lovelace;
  const { state, a, u } = await vault.fetchState();
  const built = await vault.deposit(FIRST_DEPOSIT, du);
  st.deposit = { lovelace: String(FIRST_DEPOSIT), token: String(du), shares: String(depositShares(state.shares, { a, u }, FIRST_DEPOSIT, du)) };
  return built;
});

// 7. deployments/preprod.json
const { utxo: settingsUtxo } = await settings.fetch();
const { venues: _venues, allowedAssets: _assets, ...limits } = live;
const deployment: Deployment = {
  network: "preprod",
  vaultAddress,
  vaultPolicy: vaultHash,
  settingsPolicy: settings.ref.policyId,
  settingsTokenName: settings.ref.tokenName,
  tokenPolicy: TUSD.policy,
  tokenName: TUSD.name,
  venueAddresses: [minswapOrderAddress, sundaeOrderAddress],
  settings: st.settings!,
  vault: st.params!,
  scriptRefs,
  venues: {
    minswap: {
      orderHash: MINSWAP_PREPROD.orderHash,
      orderAddress: minswapOrderAddress,
      lpAsset: MINSWAP_PREPROD.lpAsset,
      orderScriptRef: minswapOrderRef,
      batcherFee: String(MINSWAP_PREPROD.batcherFee),
    },
    sundae: {
      orderHash: SUNDAE_PREPROD.orderHash,
      orderAddress: sundaeOrderAddress,
      orderScriptRef: SUNDAE_PREPROD.orderRef,
      poolNft: SUNDAE_PREPROD.poolNft,
      priceNum: String(SUNDAE_PREPROD.curve.priceNum),
      priceDen: String(SUNDAE_PREPROD.curve.priceDen),
      feeBps: String(SUNDAE_PREPROD.curve.feeBps),
      config: SUNDAE_PREPROD.config,
      swapModule: SUNDAE_PREPROD.swapModule,
      fairnessModule: SUNDAE_PREPROD.fairnessModule,
      budget: String(SUNDAE_PREPROD.budget),
    },
  },
  vaultHash,
  stakeAddress: serializeRewardAddress(vaultHash, true, 0),
  orderBookHash: vault.scripts.orderBookHash,
  orderBookAddress: vault.scripts.orderBookAddress,
  settingsAddress: settings.ref.address,
  settingsUtxo: { txHash: settingsUtxo.input.txHash, outputIndex: settingsUtxo.input.outputIndex },
  limits: Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, typeof v === "boolean" ? v : String(v)])),
  firstDeposit: st.deposit!,
  txs: Object.fromEntries(Object.entries(st.txs).map(([k, v]) => [k, v.hash])),
  explorer: EXPLORER,
  deployedAt: new Date().toISOString(),
};
writeFileSync(OUT, json(deployment) + "\n");
log(`deploy done: vault ${vaultAddress}, ${OUT.replace(/.*\/deployments\//, "deployments/")} written`);
