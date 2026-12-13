// Reads a recorded cycle of trades (story/record.ts): the agent's proposals from
// its decision log and each transaction's outputs from preprod. A confirmed transaction is
// immutable, so its outputs are cached in this browser after the first read.
// Until those reads land (or when they fail), the cycle is built from the run
// record alone: the vault snapshots the agent logged before each transaction.
import { useEffect, useState } from "react";
import type { IFetcher, UTxO } from "@meshsdk/core";
import type { Deployment } from "../lib/deployment";
import { parseDecisions, type Decision } from "../ui/sources";
import { errorText, READ_TIMEOUT_MS, withTimeout } from "../chain/read";
import { CYCLE, type CycleRecord } from "./record";

const THREAD = "7661756c74"; // "vault"
const ORD = "4f5244"; // "ORD"
const CACHE = "handoff.tx.";

/** Preprod slot to POSIX ms (slot 0 of the Shelley-era count sits at 1655683200 s). */
export const slotTime = (slot: number) => (slot + 1_655_683_200) * 1000;

export type Value = { lovelace: bigint; token: bigint };
export type ChainTx = { hash: string; block: number; time: number; outputs: { address: string; amount: { unit: string; quantity: string }[] }[] };

type Role = "before" | "open" | "sundae" | "minswap" | "merge" | "arbitrage";
/** A transaction of the cycle; the block is known only once it is read from the chain. */
export type TxRef = { hash: string; block?: number };

export type Cycle = {
  /** "chain": every amount read from the transactions; "record": from the served decision log. */
  from: "chain" | "record";
  day: string;
  /** The arbitrage came before the paired trade (13 Dec); on 11 Dec it came after. */
  arbFirst: boolean;
  /** Agent decisions behind the open and the arbitrage, from the log. */
  open: Decision | null;
  arbitrage: Decision | null;
  /** Fields of those log lines the shared parser leaves out: the legs' expiry and the arbitrage fills. */
  openExpiry: number | null;
  fills: Fill[];
  /** Time of the log's last decision (ms), the latest moment the agent is known to have run. */
  lastDecision: number | null;
  tx: Record<Role, TxRef>;
  /** F2 is the paired trade, F1 the arbitrage. */
  vault: { beforeF2: Value; during: Value; afterF2: Value; beforeF1: Value; afterF1: Value };
  /** Per venue; null in the run record, which logs only the vault's totals. */
  legs: { sundae: Value | null; minswap: Value | null };
  returned: { sundae: Value | null; minswap: Value | null };
};

export type Gains = { paired: Value; arbitrage: Value; total: Value };

/** What each trade of a cycle added to the vault, whichever came first, and the two together. */
export function gains(c: Cycle): Gains {
  const d = (a: Value, b: Value): Value => ({ lovelace: b.lovelace - a.lovelace, token: b.token - a.token });
  const paired = d(c.vault.beforeF2, c.vault.afterF2);
  const arbitrage = d(c.vault.beforeF1, c.vault.afterF1);
  return { paired, arbitrage, total: { lovelace: paired.lovelace + arbitrage.lovelace, token: paired.token + arbitrage.token } };
}

/** The gains of several runs added up; null until every run is read. */
export function totalGains(cs: (Cycle | null)[]): Value | null {
  if (cs.some((c) => !c)) return null;
  return cs.reduce<Value>((s, c) => {
    const t = gains(c!).total;
    return { lovelace: s.lovelace + t.lovelace, token: s.token + t.token };
  }, { lovelace: 0n, token: 0n });
}

export async function readTx(p: IFetcher, hash: string): Promise<ChainTx> {
  try {
    const hit = localStorage.getItem(CACHE + hash);
    if (hit) return JSON.parse(hit) as ChainTx;
  } catch {
    // no storage: read from the chain
  }
  const [info, utxos] = await withTimeout(Promise.all([p.fetchTxInfo(hash), p.fetchUTxOs(hash)]), READ_TIMEOUT_MS, `transaction ${hash.slice(0, 8)}`);
  if (!utxos.length) throw new Error(`The chain provider returned no outputs for transaction ${hash.slice(0, 8)}`);
  const tx: ChainTx = {
    hash,
    block: Number(info.blockHeight),
    time: slotTime(Number(info.slot)),
    outputs: [...utxos]
      .sort((a: UTxO, b: UTxO) => a.input.outputIndex - b.input.outputIndex)
      .map((u) => ({ address: u.output.address, amount: u.output.amount })),
  };
  try {
    localStorage.setItem(CACHE + hash, JSON.stringify(tx));
  } catch {
    // cache is optional
  }
  return tx;
}

const qty = (amount: { unit: string; quantity: string }[], unit: string) => BigInt(amount.find((a) => a.unit === unit)?.quantity ?? "0");

export function cycleFrom(d: Deployment, venues: { minswap: string | null; sundae: string | null }, tx: Record<Role, ChainTx>, log: string, rec: CycleRecord = CYCLE): Cycle {
  const decisions = parseDecisions(log).entries;
  const token = d.tokenPolicy + d.tokenName;
  const value = (o: ChainTx["outputs"][number]): Value => ({ lovelace: qty(o.amount, "lovelace"), token: qty(o.amount, token) });
  const state = (t: ChainTx): Value => {
    const o = t.outputs.find((x) => x.address === d.vaultAddress && qty(x.amount, d.vaultPolicy + THREAD) === 1n);
    if (!o) throw new Error(`No vault state output in ${t.hash.slice(0, 8)}`);
    return value(o);
  };
  const marked = (t: ChainTx, address: string | null) => {
    const o = t.outputs.find((x) => (address === null || x.address === address) && qty(x.amount, d.vaultPolicy + ORD) > 0n);
    return o ? value(o) : null;
  };
  const live = decisions.filter((e) => !e.dryRun && e.tx);
  const ref = (t: ChainTx): TxRef => ({ hash: t.hash, block: t.block });
  const first = state(tx.before);
  const [beforeF2, beforeF1] = rec.arbFirst ? [state(tx.arbitrage), first] : [first, state(tx.merge)];
  return {
    from: "chain",
    day: rec.day,
    arbFirst: rec.arbFirst,
    open: live.find((e) => e.tx === rec.open) ?? null,
    arbitrage: live.find((e) => e.tx === rec.arbitrage) ?? null,
    ...logExtras(log, rec),
    tx: { before: ref(tx.before), open: ref(tx.open), sundae: ref(tx.sundae), minswap: ref(tx.minswap), merge: ref(tx.merge), arbitrage: ref(tx.arbitrage) },
    vault: { beforeF2, during: state(tx.open), afterF2: state(tx.merge), beforeF1, afterF1: state(tx.arbitrage) },
    legs: { sundae: marked(tx.open, venues.sundae), minswap: marked(tx.open, venues.minswap) },
    returned: { sundae: marked(tx.sundae, d.vaultAddress), minswap: marked(tx.minswap, d.vaultAddress) },
  };
}

/**
 * The cycle from the decision log alone. The agent logged the vault before
 * each transaction it sent: before the open, before the merge (orders out) and
 * before the arbitrage. The arbitrage result is the profit it logged for that
 * transaction. The vault after the merge is the arbitrage's snapshot when the
 * arbitrage came after; otherwise the log ends before it and the record gives
 * it. Null when any of them is missing.
 */
export function recordCycle(log: string, rec: CycleRecord = CYCLE): Cycle | null {
  const live = parseDecisions(log).entries.filter((e) => !e.dryRun && e.tx);
  const at = (h: string) => live.find((e) => e.tx === h) ?? null;
  const [open, merge, arbitrage] = [at(rec.open), at(rec.merge), at(rec.arbitrage)];
  if (!open?.vault || !merge?.vault || !arbitrage?.vault || !arbitrage.profit) return null;
  const v = (x: { ada: bigint; token: bigint }): Value => ({ lovelace: x.ada, token: x.token });
  const afterF2 = rec.arbFirst ? rec.settled : v(arbitrage.vault);
  if (!afterF2) return null;
  const beforeF1 = v(arbitrage.vault);
  const p = arbitrage.profit;
  return {
    from: "record",
    day: rec.day,
    arbFirst: rec.arbFirst,
    open,
    arbitrage,
    ...logExtras(log, rec),
    tx: {
      before: { hash: rec.before },
      open: { hash: rec.open },
      sundae: { hash: rec.returns.sundae },
      minswap: { hash: rec.returns.minswap },
      merge: { hash: rec.merge },
      arbitrage: { hash: rec.arbitrage },
    },
    vault: {
      beforeF2: v(open.vault),
      during: v(merge.vault),
      afterF2,
      beforeF1,
      afterF1: p.asset === "ada" ? { ...beforeF1, lovelace: beforeF1.lovelace + p.amount } : { ...beforeF1, token: beforeF1.token + p.amount },
    },
    legs: { sundae: null, minswap: null },
    returned: { sundae: null, minswap: null },
  };
}

export type Fill = { order: string; side: "sellAda" | "buyAda"; ada: bigint; usd: bigint };

/** Expiry of the open's legs and the arbitrage's fills, read from the raw log lines of those transactions, and the last decision's time. */
export function logExtras(text: string, rec: CycleRecord = CYCLE): { openExpiry: number | null; fills: Fill[]; lastDecision: number | null } {
  let openExpiry: number | null = null;
  let fills: Fill[] = [];
  let lastDecision: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as { ts?: string; txHash?: string; decision?: { legs?: { expiry?: string }[]; fills?: { order?: { txHash?: string }; side?: string; ada?: string; usd?: string }[] } };
      const t = Date.parse(o.ts ?? "");
      if (Number.isFinite(t) && (lastDecision === null || t > lastDecision)) lastDecision = t;
      if (o.txHash === rec.open) {
        const e = o.decision?.legs?.map((l) => Number(l.expiry)).filter(Number.isFinite) ?? [];
        openExpiry = e.length ? Math.max(...e) : null;
      }
      if (o.txHash === rec.arbitrage) {
        fills = (o.decision?.fills ?? []).flatMap((f) =>
          f.order?.txHash && (f.side === "sellAda" || f.side === "buyAda") && /^\d+$/.test(f.ada ?? "") && /^\d+$/.test(f.usd ?? "")
            ? [{ order: f.order.txHash, side: f.side, ada: BigInt(f.ada!), usd: BigInt(f.usd!) }]
            : [],
        );
      }
    } catch {
      // the shared parser reports bad lines
    }
  }
  return { openExpiry, fills, lastDecision };
}

export type CycleRead = { cycle: Cycle | null; error: string | null };

/** Read the cycle once per provider and deployment; bump `attempt` to read again after a failure. */
export function useCycle(p: IFetcher | null, d: Deployment | null, venues: { minswap: string | null; sundae: string | null }, attempt = 0, rec: CycleRecord = CYCLE): CycleRead {
  const [read, setRead] = useState<CycleRead>({ cycle: null, error: null });
  const [log, setLog] = useState<string | null>(null);

  // The run record shows at once, before any chain read.
  useEffect(() => {
    let gone = false;
    fetch(rec.log)
      .then((r) => (r.ok ? r.text() : ""), () => "")
      .then((text) => {
        if (gone) return;
        setLog(text);
        setRead((r) => (r.cycle?.from === "chain" ? r : { cycle: recordCycle(text, rec), error: r.error }));
      });
    return () => {
      gone = true;
    };
  }, [rec]);

  useEffect(() => {
    if (!p || !d || log === null || (!venues.minswap && !venues.sundae)) return;
    let gone = false;
    (async () => {
      const roles = { before: rec.before, open: rec.open, sundae: rec.returns.sundae, minswap: rec.returns.minswap, merge: rec.merge, arbitrage: rec.arbitrage };
      // The provider's pacing (lib/provider.ts) keeps at most two requests in flight.
      const entries = await Promise.all(Object.entries(roles).map(async ([k, h]) => [k, await readTx(p, h)] as const));
      return cycleFrom(d, venues, Object.fromEntries(entries) as Record<Role, ChainTx>, log, rec);
    })().then(
      (cycle) => !gone && setRead({ cycle, error: null }),
      (e) => !gone && setRead((r) => ({ cycle: r.cycle, error: errorText(e) })),
    );
    return () => {
      gone = true;
    };
  }, [p, d, log, venues.minswap, venues.sundae, attempt, rec]);
  return read;
}
