import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";
import type { IFetcher, ISubmitter } from "@meshsdk/core";

export type ProviderKind = "koios" | "blockfrost";
export type Chain = IFetcher & ISubmitter;
export type ProviderInfo = { kind: ProviderKind; provider: Chain };

// The page reaches both providers through its own dev/preview server, same-origin
// (vite.config.ts). Koios sends no CORS header on POST responses; the Blockfrost
// proxy adds the project id from frontend/.env on the server, so no key is ever
// in the page.
const origin = typeof location === "undefined" ? "http://localhost" : location.origin;

/** Keyless Koios on preprod, through the /koios proxy. */
export function koiosProvider(): Chain {
  const p = new KoiosProvider(`${origin}/koios/api/v1`);
  // Mesh sends "Bearer undefined" without a key; keyless Koios wants no header.
  const h = (p as unknown as { _axiosInstance: { defaults: { headers: Record<string, unknown> & { common: Record<string, string> } } } })._axiosInstance.defaults.headers;
  delete h.Authorization;
  delete h.common.Authorization;
  return steady(p, true);
}

type Inner = { _network: string };

/** Blockfrost on preprod through the /blockfrost proxy; the server adds the key. */
export function blockfrostProvider(): Chain {
  const p = new BlockfrostProvider(`${origin}/blockfrost`);
  // A base-URL Blockfrost provider assumes mainnet.
  (p as unknown as Inner)._network = "preprod";
  return steady(p, true);
}

/** Koios could not answer: its free limit is spent, its proxy is missing, or it kept failing. */
export const koiosDown = (p: unknown) => quotaHitAt(p) !== null || proxyMissing(p) || failedAt(p) !== null;

/**
 * Reads from Koios. Once Koios reports its free limit used up, or fails after
 * its retries, every call goes to Blockfrost instead (when the server has a
 * Blockfrost key), and the call that failed is sent again there. The switch
 * lasts for this page load. No one chooses: the page has no provider setting.
 */
export function failover(primary: Chain, fallback: Chain | null, onSwitch: (k: ProviderKind) => void = () => {}): ProviderInfo {
  const info: ProviderInfo = { kind: "koios", provider: primary };
  if (!fallback) return info;
  const use = () => {
    if (info.kind === "koios") {
      info.kind = "blockfrost";
      onSwitch("blockfrost");
    }
  };
  info.provider = new Proxy(primary as object, {
    get(_t, prop) {
      const active = (info.kind === "koios" ? primary : fallback) as unknown as Record<PropertyKey, unknown>;
      const v = active[prop];
      if (typeof v !== "function") return v;
      return async (...args: unknown[]) => {
        if (info.kind === "blockfrost") return (v as (...a: unknown[]) => unknown).apply(active, args);
        let out: unknown;
        try {
          out = await (v as (...a: unknown[]) => unknown).apply(active, args);
        } catch (e) {
          if (!koiosDown(primary)) throw e;
        }
        // Mesh turns a failed address query into an empty list, so check the marks too.
        if (!koiosDown(primary)) return out;
        use();
        const f = (fallback as unknown as Record<PropertyKey, (...a: unknown[]) => unknown>)[prop]!;
        return f.apply(fallback, args);
      };
    },
  }) as Chain;
  return info;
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

const FAILED = Symbol("failed");
/** When this provider last gave up on a request after its retries, or null since its last success. */
export const failedAt = (p: unknown): number | null => (p as { [FAILED]?: number } | null)?.[FAILED] ?? null;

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
  const mark = p as { [QUOTA]?: number; [NO_PROXY]?: boolean; [FAILED]?: number };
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
      delete mark[FAILED];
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
      if (!c || !transient(err)) throw e;
      if ((c.__tries ?? 0) >= PACING.retries) {
        mark[FAILED] = Date.now();
        throw e;
      }
      c.__tries = (c.__tries ?? 0) + 1;
      const after = Number(err.response?.headers?.["retry-after"]);
      const ms = Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 10_000) : PACING.baseMs * 2 ** (c.__tries - 1) * (0.75 + Math.random() * 0.5);
      await new Promise((r) => setTimeout(r, ms));
      return ax.request(c);
    },
  );
  return p;
}
