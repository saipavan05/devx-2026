// Count-based books: the vault tracks ORD markers, not individual orders.
import type { Decision, VaultView } from "./types.js";

export type Books = {
  /** ORD minted by the open window, when known. */
  placed: bigint | undefined;
  /** ORD at the vault address as returns, waiting for a `Merge`. */
  returned: bigint;
  /** ORD still outstanding (state `pending`). */
  pending: bigint;
  /** Legs still at a DEX: pending minus returned. */
  live: bigint;
};

export function booksOf(v: VaultView): Books {
  const live = v.pending - v.returned;
  return { placed: v.placed, returned: v.returned, pending: v.pending, live: live > 0n ? live : 0n };
}

export const booksClosed = (v: VaultView) => v.pending === 0n;

/**
 * What the open books call for, or null when they are closed and clean.
 * Before the window end the agent only merges returns; at or after it,
 * live legs are cancelled and returns merged.
 */
export function booksDecision(v: VaultView, now: bigint): Decision | null {
  const b = booksOf(v);
  if (b.pending === 0n && b.returned === 0n) return null;
  if (b.pending === 0n) return { kind: "merge", reason: `${b.returned} stray ORD at the vault address`, returned: b.returned };
  if (now < v.windowEnd) {
    if (b.returned > 0n) {
      return { kind: "merge", reason: `window open until ${v.windowEnd}; ${b.returned} of ${b.pending} legs returned`, returned: b.returned };
    }
    return { kind: "none", reason: `window open until ${v.windowEnd}; ${b.live} legs live, none returned` };
  }
  if (b.live > 0n) {
    return { kind: "cancel", reason: `window ended at ${v.windowEnd}; ${b.live} legs still live`, live: b.live, returned: b.returned };
  }
  return { kind: "merge", reason: `window ended; all ${b.returned} legs returned`, returned: b.returned };
}
