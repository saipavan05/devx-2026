// Where the vault view and limits come from: the Settings and state UTxOs, read through
// a Mesh provider and decoded by vault.ts. `EnvVaultSource` is a file stand-in for dry runs.
import { readFileSync } from "node:fs";
import {
  BlockfrostProvider,
  KoiosProvider,
  type NetworkInput,
  type TxWallet,
  YaciProvider,
} from "@meshsdk/core";
import type { GiftCardProvider } from "../contract.js";
import { type HandoffContext, HandoffVault, type ScriptRefs, VaultSettingsInstance } from "../handoff.js";
import { resolveNetwork } from "../node.js";
import type { SettingsDeployment } from "../settings.js";
import type { VaultParams } from "../vault.js";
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

/** Devnet when INDEXER_URL is set; else Blockfrost (PROVIDER=blockfrost + PROVIDER_KEY) or Koios on preprod (KOIOS_KEY optional). */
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
  if (env.PROVIDER === "blockfrost") {
    if (!env.PROVIDER_KEY) throw new Error("PROVIDER=blockfrost needs PROVIDER_KEY");
    return { provider: new BlockfrostProvider(env.PROVIDER_KEY), network: "preprod", networkId: 0, devnet: false };
  }
  const koios = env.KOIOS_KEY ? new KoiosProvider("preprod", env.KOIOS_KEY) : new KoiosProvider("https://preprod.koios.rest/api/v1");
  return { provider: koios, network: "preprod", networkId: 0, devnet: false };
}

/** What AGENT_VAULT_PARAMS (a JSON file) names: the Settings deployment, the vault's parameters and its reference scripts. */
export type VaultIdentity = { settings: SettingsDeployment; vault: VaultParams; scriptRefs?: ScriptRefs };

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
