// Read pairs for `?simulate-live=` (dev builds only). The trades replay the
// recorded cycle's own transactions as if just seen; deposits and withdrawals
// are synthetic test values with made-up hashes, not a real run.
import type { Cycle, Value } from "../../story/cycle";
import type { LiveKind, Snap } from "../../story/live";

const ADA = 1_000_000n;
const SHARES = 2_000_000_000n;
const SYNTHETIC = { deposit: "3".repeat(64), withdraw: "4".repeat(64) };

const snap = (hash: string, value: Value, o: Partial<Snap> = {}): Snap => ({ hash, value, shares: SHARES, pending: 0n, windowEnd: null, books: [], ...o });
const plus = (v: Value, lovelace: bigint, token: bigint): Value => ({ lovelace: v.lovelace + lovelace, token: v.token + token });

/** The read before and the read after the simulated transaction; null until the cycle it replays is loaded. */
export function simulatedReads(kind: LiveKind, cycle: Cycle | null): [Snap, Snap] | null {
  const base: Value = cycle?.vault.afterF1 ?? { lovelace: 2_000n * ADA, token: 100n * ADA };
  if (kind === "deposit") return [snap(cycle?.tx.arbitrage.hash ?? "5".repeat(64), base), snap(SYNTHETIC.deposit, plus(base, 1_000n * ADA, 25n * ADA), { shares: SHARES + 500_000_000n })];
  if (kind === "withdraw") return [snap(cycle?.tx.arbitrage.hash ?? "5".repeat(64), base), snap(SYNTHETIC.withdraw, plus(base, -400n * ADA, -10n * ADA), { shares: SHARES - 200_000_000n })];
  if (!cycle) return null;
  const v = cycle.vault;
  const books = [
    ...(cycle.legs.minswap ? [{ venue: "minswap" as const, value: cycle.legs.minswap }] : []),
    ...(cycle.legs.sundae ? [{ venue: "sundae" as const, value: cycle.legs.sundae }] : []),
  ];
  if (kind === "open") return [snap(cycle.tx.before.hash, v.beforeF2), snap(cycle.tx.open.hash, v.during, { pending: 2n, books })];
  if (kind === "settle") return [snap(cycle.tx.open.hash, v.during, { pending: 2n }), snap(cycle.tx.merge.hash, v.afterF2, { windowEnd: 1n })];
  return [snap(cycle.tx.merge.hash, v.afterF2, { windowEnd: 1n }), snap(cycle.tx.arbitrage.hash, v.afterF1, { windowEnd: 1n })];
}
