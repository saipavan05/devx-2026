import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";
import type { IFetcher, ISubmitter } from "@meshsdk/core";

export type ProviderKind = "koios" | "blockfrost";
export type ProviderInfo = { kind: ProviderKind; provider: IFetcher & ISubmitter };
export type ProviderEnv = { PROVIDER?: string; PROVIDER_KEY?: string; PROVIDER_URL?: string };

const STORE = "handoff.provider";

export function providerKind(raw?: string): ProviderKind {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "" || v === "koios") return "koios";
  if (v === "blockfrost") return "blockfrost";
  throw new Error(`Unknown PROVIDER "${raw}": use koios or blockfrost`);
}

type Inner = { _axiosInstance: { defaults: { headers: { common: Record<string, string> } } }; _network: string };

/** A base-URL Blockfrost provider sends no key and assumes mainnet; set both here. */
function withProjectId(p: BlockfrostProvider, key: string): BlockfrostProvider {
  const inner = p as unknown as Inner;
  inner._axiosInstance.defaults.headers.common.project_id = key;
  inner._network = "preprod";
  return p;
}

// In the browser Koios is reached through the dev/preview server's /koios
// proxy (vite.config.ts): Koios sends no CORS header on POST responses.
const koiosBase = typeof location === "undefined" ? "" : `${location.origin}/koios/api/v1`;

/**
 * Koios works without a key. Blockfrost needs the user's own project id; an
 * optional base URL points it at another Blockfrost-style endpoint (for
 * example a Demeter host, where the key is sent as the project id).
 */
export function selectProvider(env: ProviderEnv): ProviderInfo {
  const kind = providerKind(env.PROVIDER);
  const key = (env.PROVIDER_KEY ?? "").trim();
  const url = (env.PROVIDER_URL ?? "").trim().replace(/\/+$/, "");
  if (kind === "blockfrost") {
    if (!key) throw new Error("Blockfrost needs your project id (key)");
    if (url) {
      if (!/^https?:\/\//.test(url)) throw new Error("The Blockfrost base URL must start with http:// or https://");
      return { kind, provider: steady(withProjectId(new BlockfrostProvider(url), key)) };
    }
    return { kind, provider: steady(new BlockfrostProvider(key)) };
  }
  return {
    kind,
    provider: koiosBase ? steady(withBearer(new KoiosProvider(koiosBase), key), true) : steady(key ? new KoiosProvider("preprod", key) : new KoiosProvider("preprod")),
  };
}

/** Retry and pacing for every request a provider sends; `baseMs` is the first backoff. */
export const PACING = { maxInFlight: 2, retries: 4, baseMs: 600 };

type AxiosLike = {
  interceptors: {
    request: { use: (f: (c: Cfg) => Promise<Cfg>) => void };
    response: { use: (ok: (r: unknown) => unknown, bad: (e: unknown) => unknown) => void };
  };
  request: (c: Cfg) => Promise<unknown>;
};
type Cfg = { __tries?: number; __slot?: boolean } & Record<string, unknown>;
type HttpError = { config?: Cfg; response?: { status?: number; headers?: Record<string, string>; data?: unknown } };

/** HTTP 429, a gateway error or no answer at all: worth trying again. */
export const transient = (e: HttpError) => {
  const st = e.response?.status;
  return st === undefined || st === 429 || st === 502 || st === 503 || st === 504;
};

/**
 * Koios answers 429 "Exceeded Tier Limit" once a free tier's daily quota is
 * spent. Retrying in seconds cannot help and only spends more of it.
 */
export const tierLimit = (e: HttpError) => {
  const d = e.response?.data;
  return e.response?.status === 429 && /tier limit/i.test(typeof d === "string" ? d : JSON.stringify(d ?? ""));
};

const QUOTA = Symbol("quota");
/** After a tier-limit answer, requests fail here without being sent for this long. */
export const QUOTA_HOLD_MS = 60_000;

/** When this provider last got a tier-limit answer, or null since its last success. */
export const quotaHitAt = (p: unknown): number | null => (p as { [QUOTA]?: number } | null)?.[QUOTA] ?? null;

const NO_PROXY = Symbol("no-proxy");
/** True when the page's /koios proxy answered with a web page or not at all (a static host has none). */
export const proxyMissing = (p: unknown): boolean => !!(p as { [NO_PROXY]?: boolean } | null)?.[NO_PROXY];

const looksLikeHtml = (d: unknown) => typeof d === "string" && /^\s*<(!doctype|html)/i.test(d);

/**
 * Free provider tiers throttle bursts. Every request waits for one of
 * `maxInFlight` slots, and a throttled or dropped request is retried with
 * exponential backoff (or the server's Retry-After), so a busy moment reads
 * slowly instead of failing. Mesh's providers turn a failed address query
 * into an empty list, so this is the only place a retry can happen.
 */
export function steady<P>(p: P, proxied = false): P {
  const ax = (p as unknown as { _axiosInstance: AxiosLike })._axiosInstance;
  let busy = 0;
  const waiting: (() => void)[] = [];
  const acquire = () => (busy < PACING.maxInFlight ? (busy++, Promise.resolve()) : new Promise<void>((r) => waiting.push(() => (busy++, r()))));
  const release = (c?: Cfg) => {
    if (!c?.__slot) return;
    c.__slot = false;
    busy--;
    waiting.shift()?.();
  };
  const mark = p as { [QUOTA]?: number; [NO_PROXY]?: boolean };
  ax.interceptors.request.use(async (c) => {
    const hit = mark[QUOTA];
    if (hit !== undefined && Date.now() - hit < QUOTA_HOLD_MS) throw { config: c, response: { status: 429, data: "Exceeded Tier Limit (not sent: the quota was used up moments ago)" } };
    await acquire();
    c.__slot = true;
    return c;
  });
  ax.interceptors.response.use(
    (r) => {
      const res = r as { config?: Cfg; data?: unknown };
      release(res.config);
      // A static host answers an unknown path with its index page.
      if (proxied && looksLikeHtml(res.data)) {
        mark[NO_PROXY] = true;
        throw { config: res.config, response: { status: 404, data: "the page's /koios proxy is missing on this host" } };
      }
      delete mark[QUOTA];
      delete mark[NO_PROXY];
      return r;
    },
    async (e: unknown) => {
      const err = e as HttpError;
      const c = err?.config;
      release(c);
      if (proxied && (err.response?.status === 404 || err.response?.status === 405 || looksLikeHtml(err.response?.data))) mark[NO_PROXY] = true;
      if (tierLimit(err)) {
        mark[QUOTA] ??= Date.now();
        throw e;
      }
      if (!c || !transient(err) || (c.__tries ?? 0) >= PACING.retries) throw e;
      c.__tries = (c.__tries ?? 0) + 1;
      const after = Number(err.response?.headers?.["retry-after"]);
      const ms = Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 10_000) : PACING.baseMs * 2 ** (c.__tries - 1) * (0.75 + Math.random() * 0.5);
      await new Promise((r) => setTimeout(r, ms));
      return ax.request(c);
    },
  );
  return p;
}

/** Sets the Koios key on a provider built from a base URL; keyless stays without one. */
function withBearer(p: KoiosProvider, key: string): KoiosProvider {
  const h = (p as unknown as { _axiosInstance: { defaults: { headers: { common: Record<string, string> } } } })._axiosInstance.defaults.headers.common;
  if (key) h.Authorization = `Bearer ${key}`;
  else delete h.Authorization;
  return p;
}

/** The user's choice, kept in this browser's localStorage only. */
export function loadSaved(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): ProviderEnv | null {
  try {
    const raw = storage?.getItem(STORE);
    return raw ? (JSON.parse(raw) as ProviderEnv) : null;
  } catch {
    return null;
  }
}

export function save(env: ProviderEnv, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  storage?.setItem(STORE, JSON.stringify(env));
}
