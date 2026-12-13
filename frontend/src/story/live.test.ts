import { describe, expect, it } from "vitest";
import { advance, arrive, detect, IDLE, simulateKind, type LiveEvent, type Snap } from "./live";

const snap = (hash: string, o: Partial<Snap> = {}): Snap => ({
  hash,
  value: { lovelace: 1_000_000_000n, token: 50_000_000n },
  shares: 1_000_000_000n,
  pending: 0n,
  windowEnd: null,
  books: [],
  ...o,
});
const A = "a".repeat(64);
const B = "b".repeat(64);

describe("live trade detection", () => {
  it("never fires on the first read, whatever it shows", () => {
    expect(detect(null, snap(A, { pending: 2n }), null, 0).event).toBeNull();
  });

  it("fires once for a new transaction, then not again for the same one", () => {
    const first = detect(null, snap(A), null, 0);
    const next = snap(B, { value: { lovelace: 1_009_600_000n, token: 50_000_000n } });
    const r = detect(first.seen, next, null, 1);
    expect(r.event?.kind).toBe("arbitrage");
    expect(r.event?.hash).toBe(B);
    expect(detect(r.seen, next, null, 2).event).toBeNull();
  });

  it("names each kind from the State datum", () => {
    const base = snap(A);
    expect(detect(base, snap(B, { pending: 2n }), null, 0).event?.kind).toBe("open");
    expect(detect(snap(A, { pending: 2n }), snap(B), null, 0).event?.kind).toBe("settle");
    expect(detect(base, snap(B, { shares: 2_000_000_000n }), null, 0).event?.kind).toBe("deposit");
    expect(detect(base, snap(B, { shares: 500_000_000n }), null, 0).event?.kind).toBe("withdraw");
    expect(detect(base, snap(B, { windowEnd: 5n }), null, 0).event?.kind).toBe("settle");
  });

  it("makes no trade from a number change alone", () => {
    // Same transaction, different totals: no event.
    expect(detect(snap(A), snap(A, { value: { lovelace: 5n, token: 5n } }), null, 0).event).toBeNull();
    // A new transaction that leaves the vault poorer with no State change is not named.
    expect(detect(snap(A), snap(B, { value: { lovelace: 900_000_000n, token: 50_000_000n } }), null, 0).event).toBeNull();
  });
});

describe("live trades while a replay plays", () => {
  const e = (hash: string): LiveEvent => ({ kind: "arbitrage", hash, before: snap(A).value, after: snap(A).value, books: [], seenAt: 0, time: null, simulated: false });

  it("queues during a replay and plays after it", () => {
    let p = arrive(IDLE, e(A), true);
    expect(p.playing).toBeNull();
    expect(p.queue).toHaveLength(1);
    p = advance(p, true);
    expect(p.playing).toBeNull();
    p = advance(p, false);
    expect(p.playing?.hash).toBe(A);
    expect(p.queue).toHaveLength(0);
  });

  it("plays at once when live, one at a time", () => {
    let p = arrive(IDLE, e(A), false);
    p = arrive(p, e(B), false);
    expect(p.playing?.hash).toBe(A);
    expect(p.queue.map((x) => x.hash)).toEqual([B]);
    expect(advance(p, false).playing?.hash).toBe(B);
  });
});

describe("the simulate-live dev hook", () => {
  it("is read in a dev build", () => {
    expect(simulateKind("?simulate-live=arb", true)).toBe("arbitrage");
    expect(simulateKind("?simulate-live=deposit", true)).toBe("deposit");
  });

  it("is ignored by a production build", () => {
    expect(simulateKind("?simulate-live=arb", false)).toBeNull();
    expect(simulateKind("?simulate-live=deposit", false)).toBeNull();
  });
});
