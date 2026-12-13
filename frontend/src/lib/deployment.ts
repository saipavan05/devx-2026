import { vaultScripts, type VaultParams } from "devx-2026-off-chain";
import { DEPLOYMENT_URL } from "../config";

type OutRef = { txHash: string; outputIndex: number };

/**
 * deployments/preprod.json. Hex fields are lowercase hex; names are hex too.
 * The same `vault`, `settings` and `scriptRefs` objects the agent reads
 * (AGENT_VAULT_PARAMS) are accepted; they are what the builders need.
 */
export type Deployment = {
  vaultAddress: string;
  /** Policy of all vault tokens: thread NFT "vault", shares "HPS", order markers. */
  vaultPolicy: string;
  settingsPolicy: string;
  settingsTokenName: string;
  tokenPolicy: string;
  /** Hex asset name of the pool's second asset (tUSD). */
  tokenName: string;
  /** Addresses of approved venues, to look up open orders. Optional. */
  venueAddresses: string[];
  /** Vault script parameters. Needed to deposit and withdraw. */
  vault?: VaultParams;
  /** Settings deployment: seed, auth key, apply delay. Needed to deposit and withdraw. */
  settings?: { seedUtxo: OutRef; authKeyHash: string; applyDelay: number };
  /** Published reference scripts. Optional; transactions are larger without them. */
  scriptRefs?: { vault: OutRef; orderBook: OutRef };
};

const REQUIRED = [
  "vaultAddress",
  "vaultPolicy",
  "settingsPolicy",
  "settingsTokenName",
  "tokenPolicy",
  "tokenName",
] as const;

const isStr = (v: unknown): v is string => typeof v === "string" && v !== "";
const isRef = (v: unknown): v is OutRef =>
  typeof v === "object" && v !== null && isStr((v as OutRef).txHash) && Number.isInteger((v as OutRef).outputIndex);

function parseVault(v: unknown): VaultParams | undefined {
  const o = v as Record<string, unknown> | null;
  if (!o || !isStr(o.settingsPolicy) || !isStr(o.settingsName) || !isStr(o.tokenPolicy) || !isStr(o.tokenName)) return undefined;
  return isRef(o.seed) ? (o as unknown as VaultParams) : undefined;
}

function parseSettings(v: unknown): Deployment["settings"] {
  const o = v as Record<string, unknown> | null;
  if (!o || !isRef(o.seedUtxo) || !isStr(o.authKeyHash) || typeof o.applyDelay !== "number") return undefined;
  return { seedUtxo: o.seedUtxo, authKeyHash: o.authKeyHash, applyDelay: o.applyDelay };
}

/** Validate a parsed JSON value; returns null when it is not a usable deployment. */
export function parseDeployment(raw: unknown): Deployment | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = { ...(raw as Record<string, unknown>) };
  const vault = parseVault(o.vault);
  // Flat fields the vault parameters already determine can be left out.
  if (vault) {
    o.settingsPolicy ||= vault.settingsPolicy;
    o.settingsTokenName ||= vault.settingsName;
    o.tokenPolicy ||= vault.tokenPolicy;
    o.tokenName ||= vault.tokenName;
    if (!isStr(o.vaultAddress) || !isStr(o.vaultPolicy)) {
      try {
        const s = vaultScripts(vault, 0);
        o.vaultAddress ||= s.vaultAddress;
        o.vaultPolicy ||= s.vaultHash;
      } catch {
        // no bundled blueprint: the flat fields must be given
      }
    }
  }
  for (const k of REQUIRED) if (!isStr(o[k])) return null;
  const refs = o.scriptRefs as Record<string, unknown> | undefined;
  return {
    vaultAddress: o.vaultAddress as string,
    vaultPolicy: o.vaultPolicy as string,
    settingsPolicy: o.settingsPolicy as string,
    settingsTokenName: o.settingsTokenName as string,
    tokenPolicy: o.tokenPolicy as string,
    tokenName: o.tokenName as string,
    venueAddresses: Array.isArray(o.venueAddresses) ? o.venueAddresses.filter(isStr) : [],
    vault,
    settings: parseSettings(o.settings),
    scriptRefs: refs && isRef(refs.vault) && isRef(refs.orderBook) ? { vault: refs.vault, orderBook: refs.orderBook } : undefined,
  };
}

/** Parse the text of a deployment file. */
export function parseDeploymentText(text: string): Deployment | null {
  try {
    return parseDeployment(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Why deposits and withdrawals cannot be built from this deployment; null when they can. */
export function transactBlocker(d: Deployment | null | undefined): string | null {
  if (!d) return "No deployment is loaded. Load deployments/preprod.json to deposit or withdraw.";
  if (!d.vault || !d.settings) return "The deployment file has no vault and settings parameters, so transactions cannot be built.";
  return null;
}

/** Fallback: the VITE_* variables of .env.example. */
export function deploymentFromEnv(env: Record<string, string | undefined>): Deployment | null {
  return parseDeployment({
    vaultAddress: env.VITE_VAULT_ADDRESS,
    vaultPolicy: env.VITE_VAULT_POLICY,
    settingsPolicy: env.VITE_SETTINGS_POLICY,
    settingsTokenName: env.VITE_SETTINGS_TOKEN_NAME,
    tokenPolicy: env.VITE_TOKEN_POLICY,
    tokenName: env.VITE_TOKEN_NAME,
  });
}

/** Load a deployment file from a URL (default: the served deployments/preprod.json). */
export async function fetchDeployment(url: string = DEPLOYMENT_URL, fetchFn: typeof fetch = fetch): Promise<Deployment | null> {
  try {
    const res = await fetchFn(url);
    const type = res.headers.get("content-type") ?? "";
    if (res.ok && type.includes("json")) return parseDeployment(await res.json());
  } catch {
    // no file or unreadable
  }
  return null;
}

/** File first, then env vars; null (not deployed yet) when neither is usable. */
export async function loadDeployment(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch = fetch,
  url: string = DEPLOYMENT_URL,
): Promise<Deployment | null> {
  return (await fetchDeployment(url, fetchFn)) ?? deploymentFromEnv(env);
}
