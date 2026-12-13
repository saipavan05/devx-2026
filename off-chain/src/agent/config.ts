// Where the vault view and limits come from: the Settings and state UTxOs, read through
// a Mesh provider and decoded by vault.ts. `EnvVaultSource` is a file stand-in for dry runs.
import { readFileSync } from "node:fs";
import { type NetworkInput, type TxWallet, YaciProvider } from "@meshsdk/core";
import type { UTxO } from "@meshsdk/core";
import type { GiftCardProvider } from "../contract.js";
import type { Deployment } from "../deployment.js";
import { minswapCancelSpend } from "../dex/minswap.js";
import { minswapPool, type PoolFetchers, sundaePool } from "../dex/pools.js";
import { type SundaeDeployment, SUNDAE_PREPROD } from "../dex/sundae.js";
import { type HandoffContext, HandoffVault, type ScriptRefs, VaultSettingsInstance } from "../handoff.js";
import { resolveNetwork } from "../node.js";
import { preprodProvider } from "../provider.js";
import type { SettingsDeployment } from "../settings.js";
import type { AssetClass, VaultParams } from "../vault.js";
import { type Routes, sundaeRoute } from "./executor.js";
import type { Limits, VaultView } from "./types.js";

export interface VaultSource {
  read(now: bigint): Promise<{ vault: VaultView; limits: Limits }>;
}

const ADA = 1_000_000n;

export const DEFAULT_LIMITS: Limits = {
  paused: false,
  minProfitLovelace: 500_000n,
  minProfitToken: 500_000n,
  maxLegLovelace: 40n * ADA,
  maxLegToken: 20n * ADA,
  maxBatcherFee: 3n * ADA,
  maxPriceDeviationBps: 300n,
  maxLegsPerWindow: 2n,
  maxWindowMs: 30n * 60_000n,
  withdrawWindowMs: 10n * 60_000n,
  periodMs: 24n * 3_600_000n,
  maxLossPerPeriod: 5n * ADA,
};

export const DEFAULT_VAULT: VaultView = {
  ada: 100n * ADA,
  usd: 50n * ADA,
  pending: 0n,
  returned: 0n,
  windowEnd: 0n,
  periodEnd: 0n,
  periodLoss: 0n,
  haltedUntil: 0n,
  tradeAfter: 0n,
};

const revive = <T extends object>(base: T, over: object): T => {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over) as [string, unknown][]) {
    if (!(k in base)) throw new Error(`unknown field ${k}`);
    out[k] = typeof (base as Record<string, unknown>)[k] === "bigint" ? BigInt(v as string | number) : v;
  }
  return out as unknown as T;
};

/** Stand-in vault: defaults, overridden by the JSON file in AGENT_VAULT_FILE ({ vault?, limits? }). */
export class EnvVaultSource implements VaultSource {
  constructor(private readonly file = process.env.AGENT_VAULT_FILE) {}
  async read(): Promise<{ vault: VaultView; limits: Limits }> {
    const o = this.file ? (JSON.parse(readFileSync(this.file, "utf8")) as { vault?: object; limits?: object }) : {};
    return { vault: revive(DEFAULT_VAULT, o.vault ?? {}), limits: revive(DEFAULT_LIMITS, o.limits ?? {}) };
  }
}

// --- The chain ------------------------------------------------------------------

/** ORD at the vault address as returns: legs that came back and wait for a merge. */
async function returnedOrd(vault: HandoffVault): Promise<bigint> {
  let n = 0n;
  for (const u of await vault.fetchReturns()) {
    for (const a of u.output.amount) if (a.unit === vault.scripts.ordUnit) n += BigInt(a.quantity);
  }
  return n;
}

/** Reads the state UTxO and the Settings UTxO of one vault. */
export class ChainVaultSource implements VaultSource {
  constructor(private readonly vault: HandoffVault) {}

  async read(): Promise<{ vault: VaultView; limits: Limits }> {
    const [{ state, a, u }, { limits }, returned] = await Promise.all([
      this.vault.fetchState(),
      this.vault.settings.fetch(),
      returnedOrd(this.vault),
    ]);
    return {
      vault: {
        ada: a,
        usd: u,
        pending: state.pending,
        returned,
        windowEnd: state.window?.windowEnd ?? 0n,
        periodEnd: state.periodEnd,
        periodLoss: state.periodLoss,
        haltedUntil: state.haltedUntil,
        tradeAfter: state.tradeAfter,
      },
      limits: {
        paused: limits.paused,
        minProfitLovelace: limits.minProfitLovelace,
        minProfitToken: limits.minProfitToken,
        maxLegLovelace: limits.maxLegLovelace,
        maxLegToken: limits.maxLegToken,
        maxBatcherFee: limits.maxBatcherFee,
        maxPriceDeviationBps: limits.maxPriceDeviationBps,
        maxLegsPerWindow: limits.maxLegsPerWindow,
        maxWindowMs: limits.maxWindowMs,
        withdrawWindowMs: limits.withdrawWindowMs,
        periodMs: limits.periodMs,
        maxLossPerPeriod: limits.maxLossPerPeriod,
      },
    };
  }
}

export type Chain = { provider: GiftCardProvider; network: NetworkInput; networkId: 0 | 1; devnet: boolean };

/** Devnet when INDEXER_URL is set; else preprod through `preprodProvider` (Demeter, or keyless Koios). */
export async function chainFromEnv(env = process.env): Promise<Chain> {
  const indexer = (env.INDEXER_URL ?? "").trim();
  if (indexer) {
    const admin = (env.YACI_ADMIN_URL ?? "").trim() || "http://localhost:10000";
    const provider = new YaciProvider(indexer, admin);
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexer, adminUrl: admin }, mnemonic: [] },
      provider,
    );
    return { provider, network, networkId: 0, devnet: true };
  }
  return { provider: preprodProvider(env).provider, network: "preprod", networkId: 0, devnet: false };
}

/** What AGENT_VAULT_PARAMS (a JSON file) names: the Settings deployment, the vault's parameters and its reference scripts. */
export type VaultIdentity = {
  settings: SettingsDeployment;
  vault: VaultParams;
  scriptRefs?: ScriptRefs;
  /** Present in deployments/preprod.json: the live venues. */
  venues?: Deployment["venues"];
  orderBookHash?: string;
};

/**
 * The vault the agent works on. `wallet` pays and signs; a read-only run
 * (dry-run, no wallet) passes none, and any build then fails.
 */
export function openVault(chain: Chain, id: VaultIdentity, wallet?: TxWallet): HandoffVault {
  const ctx: HandoffContext = { provider: chain.provider, network: chain.network, wallet: wallet ?? ({} as TxWallet) };
  return new HandoffVault(ctx, id.vault, new VaultSettingsInstance(ctx, id.settings));
}

export function readIdentity(path = process.env.AGENT_VAULT_PARAMS): VaultIdentity | null {
  return path ? (JSON.parse(readFileSync(path, "utf8")) as VaultIdentity) : null;
}

/**
 * Routes and live pools for the venues of a deployment: Minswap always, Sundae
 * when AGENT_SUNDAE=preprod.
 */
export function venuesFromDeployment(chain: Chain, venues: Deployment["venues"], token: AssetClass, env = process.env): { routes: Routes; pools: PoolFetchers } {
  const { minswap, sundae } = venues;
  let orderRef: Promise<UTxO> | undefined;
  const minswapRef = () =>
    (orderRef ??= chain.provider.fetchUTxOs(minswap.orderScriptRef.txHash, minswap.orderScriptRef.outputIndex).then((us) => {
      const u = us.find((x) => x.input.outputIndex === minswap.orderScriptRef.outputIndex);
      if (!u) throw new Error("Minswap order script reference not found");
      return u;
    }));
  const routes: Routes = {
    minswap: { address: minswap.orderAddress, lpAsset: minswap.lpAsset, cancelSpend: async (leg) => minswapCancelSpend(leg, await minswapRef()) },
  };
  const pools: PoolFetchers = { minswap: () => minswapPool(chain.provider, minswap.lpAsset, token) };
  if (env.AGENT_SUNDAE === "preprod") {
    const curve = { priceNum: BigInt(sundae.priceNum), priceDen: BigInt(sundae.priceDen), feeBps: BigInt(sundae.feeBps) };
    const deployment: SundaeDeployment = {
      ...SUNDAE_PREPROD,
      orderHash: sundae.orderHash,
      orderRef: sundae.orderScriptRef,
      config: sundae.config,
      swapModule: sundae.swapModule,
      fairnessModule: sundae.fairnessModule,
      poolNft: sundae.poolNft,
      curve,
      budget: BigInt(sundae.budget),
    };
    routes.sundae = sundaeRoute(deployment, chain.networkId, sundae.orderAddress);
    pools.sundae = () => sundaePool(chain.provider, sundae.poolNft, token, curve);
  }
  return { routes, pools };
}
