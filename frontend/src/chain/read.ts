import type { IFetcher, UTxO } from "@meshsdk/core";
import type { Deployment } from "../lib/deployment";
import { decodeSettingsView, decodeVaultState, type SettingsView, type VaultState } from "./decode";

const THREAD_NAME_HEX = "7661756c74"; // "vault"
const ORD_NAME = "4f5244"; // "ORD"
const qty = (u: UTxO, unit: string) =>
  BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");

/** How long one chain read may take before the page says it failed. */
export const READ_TIMEOUT_MS = 15_000;

/**
 * A readable line from whatever a provider threw. Mesh providers throw JSON
 * strings (`parseHttpError`) or plain objects, not Errors, so `.message` is
 * often undefined.
 */
export function errorText(e: unknown): string {
  if (e === null || e === undefined) return "no detail from the provider";
  if (typeof e === "string") {
    try {
      const o = JSON.parse(e) as unknown;
      if (o && typeof o === "object") return errorText(o);
    } catch {
      // not JSON: the string is the message
    }
    return e.trim() || "no detail from the provider";
  }
  // An HTTP client error (axios shape): the status and body sit under `response`.
  const res = typeof e === "object" ? (e as { response?: { status?: unknown; data?: unknown } }).response : undefined;
  if (res && typeof res.status === "number") return errorText({ status: res.status, data: res.data });
  if (e instanceof Error) return e.message || e.name;
  if (typeof e === "object") {
    const o = e as { status?: unknown; message?: unknown; info?: unknown; code?: unknown; data?: unknown };
    const data = o.data as { message?: unknown; error?: unknown } | string | undefined;
    const detail =
      (typeof o.message === "string" && o.message) ||
      (typeof o.info === "string" && o.info) ||
      (typeof data === "string" && data) ||
      (data && typeof data === "object" && typeof data.message === "string" && data.message) ||
      (data && typeof data === "object" && typeof data.error === "string" && data.error) ||
      (typeof o.code === "string" && o.code) ||
      "";
    if (typeof o.status === "number") {
      const what = o.status === 429 ? "rate limited" : o.status === 403 || o.status === 401 ? "refused the request" : o.status >= 500 ? "server error" : "request failed";
      return `Provider ${what} (HTTP ${o.status})${detail ? `: ${detail}` : ""}`;
    }
    if (detail) return detail;
    try {
      const s = JSON.stringify(e);
      if (s && s !== "{}") return s.slice(0, 200);
    } catch {
      // circular: fall through
    }
  }
  return String(e);
}

/** Reject with a plain message when `p` takes longer than `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`No answer from the chain provider for ${Math.round(ms / 1000)} s while reading ${what}`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

export type OrderBook = {
  txRef: string;
  address: string;
  lovelace: bigint;
  token: bigint;
};

export type VaultView = {
  state: VaultState;
  lovelace: bigint;
  token: bigint;
  stateUtxo: string;
  /** Live legs: ORD-marked UTxOs at the approved venue addresses. */
  books: OrderBook[];
  /** ORD-marked UTxOs back at the vault address, waiting for a Merge. */
  returned: number;
  settings: SettingsView | null;
  settingsError?: string;
};

// Where an asset was last found. The Settings and pool tokens stay at one
// script address, so later refreshes skip the asset-address lookup.
const holderOf = new Map<string, string>();

/** The first UTxO holding `unit` that passes `ok`, looking at the remembered address first. */
export async function findHolding(p: IFetcher, unit: string, ok: (u: UTxO) => boolean = () => true): Promise<UTxO | null> {
  const pick = (list: UTxO[]) => list.find((u) => qty(u, unit) > 0n && ok(u)) ?? null;
  const known = holderOf.get(unit);
  if (known) {
    const u = pick(await p.fetchAddressUTxOs(known, unit));
    if (u) return u;
    holderOf.delete(unit);
  }
  for (const { address } of await p.fetchAssetAddresses(unit)) {
    const u = pick(await p.fetchAddressUTxOs(address, unit));
    if (u) {
      holderOf.set(unit, address);
      return u;
    }
  }
  return null;
}

export const forgetHoldings = () => holderOf.clear();

/**
 * Mesh's Koios and Blockfrost providers answer a failed address query with an
 * empty list, so an empty answer cannot tell a missing vault from a failed
 * read. The page never claims the vault is gone; it says the read failed.
 */
export const NO_STATE = "the provider returned nothing for the vault's address: a failed or rate-limited read, not a missing vault";

/** Read the state UTxO, pool, open orders and live Settings through the provider. */
export async function loadVault(p: IFetcher, d: Deployment): Promise<VaultView> {
  // One address query gives both the state UTxO and any returned orders.
  const atVault = await p.fetchAddressUTxOs(d.vaultAddress);
  const threadUnit = d.vaultPolicy + THREAD_NAME_HEX;
  const thread = atVault.find((u) => qty(u, threadUnit) > 0n) ?? null;
  if (!thread?.output.plutusData) throw new Error(NO_STATE);
  const state = decodeVaultState(thread.output.plutusData);
  const tokenUnit = d.tokenPolicy + d.tokenName;

  const ordUnit = d.vaultPolicy + ORD_NAME;
  const books: OrderBook[] = [];
  for (const addr of d.venueAddresses) {
    for (const u of await p.fetchAddressUTxOs(addr, ordUnit)) {
      books.push({
        txRef: `${u.input.txHash}#${u.input.outputIndex}`,
        address: addr,
        lovelace: qty(u, "lovelace"),
        token: qty(u, tokenUnit),
      });
    }
  }
  const returned = atVault.filter((u) => qty(u, ordUnit) > 0n).length;

  let settings: SettingsView | null = null;
  let settingsError: string | undefined;
  try {
    const unit = d.settingsPolicy + d.settingsTokenName;
    const u = await findHolding(p, unit);
    if (!u?.output.plutusData) throw new Error("The chain provider returned no Settings UTxO");
    settings = decodeSettingsView(u.output.plutusData);
  } catch (e) {
    settingsError = errorText(e);
  }

  return {
    state,
    lovelace: qty(thread, "lovelace"),
    token: qty(thread, tokenUnit),
    stateUtxo: `${thread.input.txHash}#${thread.input.outputIndex}`,
    books,
    returned,
    settings,
    settingsError,
  };
}
