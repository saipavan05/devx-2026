// New vault transactions, seen between two reads of the chain. Each refresh
// reads the vault's state UTxO; when the transaction that made it changes, the
// page has seen a new vault transaction and names it from the State datum
// before and after it (or from its role, when it is one of the cycle's). The
// first read is the baseline, so old trades never play as new ones.
import type { VaultView } from "../chain/read";
import type { Cycle, Value } from "./cycle";

export type LiveKind = "open" | "settle" | "arbitrage" | "deposit" | "withdraw";

/** What one read saw: the state UTxO's transaction, the vault's totals and State fields, and the orders out. */
export type Snap = {
  hash: string;
  value: Value;
  shares: bigint;
  pending: bigint;
  windowEnd: bigint | null;
  books: { venue: "minswap" | "sundae"; value: Value }[];
};

export type LiveEvent = {
  kind: LiveKind;
  hash: string;
  before: Value;
  after: Value;
  books: Snap["books"];
  /** When this page saw it (ms); the transaction's own time replaces it once read. */
  seenAt: number;
  time: number | null;
  block?: number;
  simulated: boolean;
};

export function snapOf(v: VaultView, sundaeAddress: string | undefined): Snap {
  return {
    hash: v.stateUtxo.split("#")[0]!,
    value: { lovelace: v.lovelace, token: v.token },
    shares: v.state.shares,
    pending: v.state.pending,
    windowEnd: v.state.window?.windowEnd ?? null,
    books: v.books.map((b) => ({ venue: b.address === sundaeAddress ? "sundae" : "minswap", value: { lovelace: b.lovelace, token: b.token } })),
  };
}

const ROLE: Partial<Record<keyof Cycle["tx"], LiveKind>> = { before: "deposit", open: "open", merge: "settle", arbitrage: "arbitrage" };

/**
 * What the transaction between two reads did. A hash that is one of the
 * cycle's transactions takes its role. Otherwise the State datum decides, and
 * anything it cannot name is null: a changed number alone is never a trade.
 */
export function classify(prev: Snap, next: Snap, cycle: Cycle | null): LiveKind | null {
  if (cycle) {
    for (const [role, ref] of Object.entries(cycle.tx)) if (ref.hash === next.hash) return ROLE[role as keyof Cycle["tx"]] ?? null;
  }
  if (prev.pending === 0n && next.pending > 0n) return "open";
  if (prev.pending > 0n && next.pending === 0n) return "settle";
  if (prev.pending > 0n || next.pending > 0n) return null;
  if (next.shares > prev.shares) return "deposit";
  if (next.shares < prev.shares) return "withdraw";
  // An open and its settle both landed between the reads: the settle opens a new exit window.
  if (next.windowEnd !== null && next.windowEnd !== prev.windowEnd) return "settle";
  const da = next.value.lovelace - prev.value.lovelace;
  const dt = next.value.token - prev.value.token;
  if (da >= 0n && dt >= 0n && da + dt > 0n) return "arbitrage";
  return null;
}

/** Compare a read with the last one seen; the first read only sets the baseline. */
export function detect(seen: Snap | null, next: Snap, cycle: Cycle | null, now: number, simulated = false): { seen: Snap; event: LiveEvent | null } {
  if (!seen || seen.hash === next.hash) return { seen: seen ?? next, event: null };
  const kind = classify(seen, next, cycle);
  const event = kind && { kind, hash: next.hash, before: seen.value, after: next.value, books: next.books, seenAt: now, time: null, simulated };
  return { seen: next, event };
}

/** Live events wait while the visitor watches a replay, and play one at a time. */
export type Player = { playing: LiveEvent | null; queue: LiveEvent[] };

export const IDLE: Player = { playing: null, queue: [] };

export function arrive(p: Player, e: LiveEvent, replayOn: boolean): Player {
  return replayOn || p.playing ? { ...p, queue: [...p.queue, e] } : { ...p, playing: e };
}

/** The live event finished, or the replay ended: play the next one waiting, if the visitor is not watching a replay. */
export function advance(p: Player, replayOn: boolean): Player {
  if (replayOn) return { playing: null, queue: p.queue };
  const [head, ...rest] = p.queue;
  return { playing: head ?? null, queue: rest };
}

/** `?simulate-live=<kind>` in a dev build only; a production build never reads it. */
export function simulateKind(search: string, dev: boolean): LiveKind | null {
  if (!dev) return null;
  const k = new URLSearchParams(search).get("simulate-live");
  const alias: Record<string, LiveKind> = { arb: "arbitrage", arbitrage: "arbitrage", open: "open", settle: "settle", merge: "settle", deposit: "deposit", withdraw: "withdraw" };
  return k ? (alias[k] ?? null) : null;
}
