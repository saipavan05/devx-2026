// Presentational helpers: fixed-decimal amounts, short hashes, explorer links,
// durations and the vault's status line. No chain logic here.

export const EXPLORER = "https://preprod.cardanoscan.io";

/** ADA and tUSD both have 6 decimals (tUSD per docs/preprod-pools.md). */
export const DECIMALS = 6;

/**
 * `v` base units as a decimal string with exactly `dp` places, grouped,
 * rounded to nearest (half away from zero). The one formatter for every amount
 * on the page, so the same figure never shows two ways.
 */
export function units(v: bigint, dp = 2, decimals = DECIMALS): string {
  const neg = v < 0n;
  let abs = neg ? -v : v;
  if (dp < decimals) {
    const step = 10n ** BigInt(decimals - dp);
    abs = ((abs + step / 2n) / step) * step;
  }
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, "0").slice(0, dp);
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg && abs > 0n ? "-" : ""}${grouped}${dp > 0 ? "." + frac : ""}`;
}

/** A change with its sign, rounded like `units`: +7.86, −0.50, ±0.00. */
export const signed = (v: bigint, dp = 2) => (v > 0n ? "+" : v < 0n ? "−" : "±") + units(v < 0n ? -v : v, dp);

/** A plain integer, grouped. */
/**
 * Shares as the page shows them. On chain a share is one unit, minted at about one per
 * lovelace; on screen one share is 1,000,000 units, so a share is worth about 1 ADA and is
 * shown like an ADA amount, with 2 decimals.
 */
export const SHARE_UNIT = 1_000_000n;
export const shareAmt = (v: bigint, dp = 2) => units(v, dp);

/** A share amount for an input box: plain decimals, no grouping, trailing zeros dropped. */
export const shareInput = (v: bigint) => {
  const frac = (v % SHARE_UNIT).toString().padStart(6, "0").replace(/0+$/, "");
  return `${v / SHARE_UNIT}${frac ? "." + frac : ""}`;
};

export const count = (v: bigint | number) => BigInt(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Keep the start and end of a long hash or address. */
export function middle(s: string, head = 10, tail = 6): string {
  return s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s;
}

export type HashKind = "tx" | "address" | "policy";

/** Cardanoscan link; a `txHash#index` reference links to its transaction. */
export function explorerUrl(kind: HashKind, value: string): string {
  if (kind === "tx") return `${EXPLORER}/transaction/${value.split("#")[0]}`;
  if (kind === "policy") return `${EXPLORER}/tokenPolicy/${value}`;
  return `${EXPLORER}/address/${value}`;
}

/** Basis points as a percentage with two places: 300 -> "3.00%". */
export const bpsPct = (bps: bigint | number) => `${(Number(bps) / 100).toFixed(2)}%`;

/** A compact duration that drops zero parts: "1d", "1d 4h", "4h 12m", "30m", "12m 05s", "42s". */
export function duration(ms: number): string {
  if (ms <= 0) return "0s";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${String(m).padStart(2, "0")}m` : `${h}h`;
  if (m) return sec ? `${m}m ${String(sec).padStart(2, "0")}s` : `${m}m`;
  return `${sec}s`;
}

/** Date and time in UTC, to the minute, with the zone said: "11 Dec 2026, 18:25 UTC". */
export const when = (ms: number | bigint) =>
  new Date(Number(ms)).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" }) + " UTC";

/**
 * When a red-team report's attempts ran: "11 Dec 2026, 18:41 UTC", or
 * "11 Dec 2026, runs at 18:26 and 18:41 UTC" when they were made at
 * different times. Falls back to the report's own time.
 */
export function runTimes(attempts: { ts?: string }[], generatedAt?: string): string | null {
  const ms = attempts.map((a) => Date.parse(a.ts ?? "")).filter(Number.isFinite);
  if (!ms.length) return generatedAt && Number.isFinite(Date.parse(generatedAt)) ? `run ${when(Date.parse(generatedAt))}` : null;
  ms.sort((a, b) => a - b);
  const day = new Date(ms[0]!).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const times = [...new Set(ms.map((t) => clock(t).replace(" UTC", "")))];
  if (times.length === 1) return `run ${day}, ${times[0]} UTC`;
  return `runs on ${day} at ${times.slice(0, -1).join(", ")} and ${times.at(-1)} UTC`;
}

/** Time of day in UTC: "18:25 UTC". */
export const clock = (ms: number | bigint) =>
  new Date(Number(ms)).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" }) + " UTC";

/** A share of a limit in [0, 1]; 0 when the limit is not positive. */
export function fraction(used: bigint, limit: bigint): number {
  if (limit <= 0n || used <= 0n) return 0;
  if (used >= limit) return 1;
  return Number((used * 10_000n) / limit) / 10_000;
}

/** A tUSD-per-ADA price from a ratio of base units, as a `dp`-place decimal rounded half up. */
export function price(num: bigint, den: bigint, dp = 4): string {
  if (den === 0n) return "n/a";
  const scale = 10n ** BigInt(dp);
  const v = (2n * num * scale + den) / (2n * den);
  return `${v / scale}.${(v % scale).toString().padStart(dp, "0")}`;
}

/** tUSD base units a 1,000 ADA deposit needs at the vault's mix, rounded up (the script takes no less). */
export const tokenPer1000Ada = (token: bigint, lovelace: bigint): bigint | null => (lovelace > 0n ? (1_000_000_000n * token + lovelace - 1n) / lovelace : null);

/** Relative change of `now` against `then`, both ratios a/b, in percent with 2 places. */
export function changePct(nowNum: bigint, nowDen: bigint, thenNum: bigint, thenDen: bigint): string | null {
  if (nowDen === 0n || thenDen === 0n || thenNum === 0n) return null;
  // (now / then - 1) * 100 in tenths of a basis point, then rounded to the nearest basis point
  const tenths = (nowNum * thenDen * 100_000n) / (nowDen * thenNum) - 100_000n;
  const sign = tenths < 0n ? "-" : "+";
  const abs = ((tenths < 0n ? -tenths : tenths) + 5n) / 10n;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}%`;
}

// --- Vault status -------------------------------------------------------------------

export type Tone = "ready" | "wait" | "active" | "halt" | "paused";

export type StatusInput = {
  paused: boolean | null;
  pending: bigint;
  windowEnd: bigint | null;
  haltedUntil: bigint;
  tradeAfter: bigint;
};

export type Status = {
  tone: Tone;
  title: string;
  detail: string;
  /** When the state changes on its own, if it does. */
  until: number | null;
  deposits: boolean;
  withdrawals: boolean;
};

/** What the vault allows now, in the order its rules apply. */
export function vaultStatus(s: StatusInput, now: number): Status {
  const booksClosed = s.pending === 0n;
  const access = { deposits: booksClosed && s.paused !== true, withdrawals: booksClosed };
  if (s.paused) {
    return { tone: "paused", title: "Paused by the operator", detail: "No trading or deposits. Withdrawals stay open whenever no trade is in progress.", until: null, ...access };
  }
  if (s.haltedUntil > BigInt(now)) {
    return { tone: "halt", title: "Trading halted", detail: "The period's loss limit is used up. No trade or arbitrage until the period ends.", until: Number(s.haltedUntil), ...access };
  }
  if (!booksClosed) {
    const end = s.windowEnd === null ? null : Number(s.windowEnd);
    const legs = `${s.pending} order${s.pending === 1n ? "" : "s"} out`;
    if (end !== null && end <= now) {
      return { tone: "active", title: "Trade expired", detail: `${legs}. Anyone may now cancel them and return their funds to the vault.`, until: null, ...access };
    }
    return { tone: "active", title: "Trade in progress", detail: `${legs} at the venues. Deposits and withdrawals wait until the trade settles.`, until: end, ...access };
  }
  if (s.tradeAfter > BigInt(now)) {
    return { tone: "wait", title: "Exit window", detail: "No trade in progress. The agent may not start another yet, so depositors can leave first.", until: Number(s.tradeAfter), ...access };
  }
  return { tone: "ready", title: "No trade in progress", detail: "No orders out. The agent may start a trade or run an arbitrage.", until: null, ...access };
}

// --- Tweening ----------------------------------------------------------------------

/** Base units as a float, for drawing and for the in-between frames of a number tween only. */
export const toFloat = (v: bigint, decimals = DECIMALS) => Number(v) / 10 ** decimals;

/** A float at `dp` places, grouped and rounded like `units`, for tween frames. */
export function fixed(n: number, dp = 2): string {
  const neg = n < 0;
  const scale = 10 ** dp;
  const v = Math.round(Math.abs(n) * scale);
  const whole = Math.floor(v / scale);
  const frac = dp > 0 ? "." + String(v % scale).padStart(dp, "0") : "";
  return `${neg && v > 0 ? "-" : ""}${String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac}`;
}
