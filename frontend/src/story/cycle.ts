// Reads the last cycle for the replay: the agent's proposals from its decision
// log and each transaction's outputs from preprod. A confirmed transaction is
// immutable, so its outputs are cached in this browser after the first read.
// Until those reads land (or when they fail), the cycle is built from the run
// record alone: the vault snapshots the agent logged before each transaction.
import { useEffect, useState } from "react";
import type { IFetcher, UTxO } from "@meshsdk/core";
import type { Deployment } from "../lib/deployment";
import { parseDecisions, type Decision } from "../ui/sources";
import { errorText, READ_TIMEOUT_MS, withTimeout } from "../chain/read";
import { CYCLE, DECISIONS_URL } from "./record";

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
  /** Agent decisions behind the open and the arbitrage, from the log. */
  open: Decision | null;
  arbitrage: Decision | null;
  /** Fields of those log lines the shared parser leaves out: the legs' expiry and the arbitrage fills. */
  openExpiry: number | null;
  fills: Fill[];
  /** Time of the log's last decision (ms), the latest moment the agent is known to have run. */
  lastDecision: number | null;
  tx: Record<Role, TxRef>;
  vault: { beforeF2: Value; during: Value; afterF2: Value; afterF1: Value };
  /** Per venue; null in the run record, which logs only the vault's totals. */
  legs: { sundae: Value | null; minswap: Value | null };
  returned: { sundae: Value | null; minswap: Value | null };
};

async function readTx(p: IFetcher, hash: string): Promise<ChainTx> {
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

export function cycleFrom(d: Deployment, venues: { minswap: string | null; sundae: string | null }, tx: Record<Role, ChainTx>, log: string): Cycle {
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
  return {
    from: "chain",
    open: live.find((e) => e.tx === CYCLE.open) ?? null,
    arbitrage: live.find((e) => e.tx === CYCLE.arbitrage) ?? null,
    ...logExtras(log),
    tx: { before: ref(tx.before), open: ref(tx.open), sundae: ref(tx.sundae), minswap: ref(tx.minswap), merge: ref(tx.merge), arbitrage: ref(tx.arbitrage) },
    vault: { beforeF2: state(tx.before), during: state(tx.open), afterF2: state(tx.merge), afterF1: state(tx.arbitrage) },
    legs: { sundae: marked(tx.open, venues.sundae), minswap: marked(tx.open, venues.minswap) },
    returned: { sundae: marked(tx.sundae, d.vaultAddress), minswap: marked(tx.minswap, d.vaultAddress) },
  };
}

/**
 * The cycle from the decision log alone. The agent logged the vault before
 * each transaction it sent: before the open, before the merge (orders out) and
 * before the arbitrage (trade settled). The arbitrage result is the profit it
 * logged for that transaction. Null when the log lacks any of them.
 */
export function recordCycle(log: string): Cycle | null {
  const live = parseDecisions(log).entries.filter((e) => !e.dryRun && e.tx);
  const at = (h: string) => live.find((e) => e.tx === h) ?? null;
  const [open, merge, arbitrage] = [at(CYCLE.open), at(CYCLE.merge), at(CYCLE.arbitrage)];
  if (!open?.vault || !merge?.vault || !arbitrage?.vault || !arbitrage.profit) return null;
  const v = (x: { ada: bigint; token: bigint }): Value => ({ lovelace: x.ada, token: x.token });
  const afterF2 = v(arbitrage.vault);
  const p = arbitrage.profit;
  return {
    from: "record",
    open,
    arbitrage,
    ...logExtras(log),
    tx: {
      before: { hash: CYCLE.before },
      open: { hash: CYCLE.open },
      sundae: { hash: CYCLE.returns.sundae },
      minswap: { hash: CYCLE.returns.minswap },
      merge: { hash: CYCLE.merge },
      arbitrage: { hash: CYCLE.arbitrage },
    },
    vault: {
      beforeF2: v(open.vault),
      during: v(merge.vault),
      afterF2,
      afterF1: p.asset === "ada" ? { ...afterF2, lovelace: afterF2.lovelace + p.amount } : { ...afterF2, token: afterF2.token + p.amount },
    },
    legs: { sundae: null, minswap: null },
    returned: { sundae: null, minswap: null },
  };
}

export type Fill = { order: string; side: "sellAda" | "buyAda"; ada: bigint; usd: bigint };

/** Expiry of the open's legs and the arbitrage's fills, read from the raw log lines of those transactions, and the last decision's time. */
export function logExtras(text: string): { openExpiry: number | null; fills: Fill[]; lastDecision: number | null } {
  let openExpiry: number | null = null;
  let fills: Fill[] = [];
  let lastDecision: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as { ts?: string; txHash?: string; decision?: { legs?: { expiry?: string }[]; fills?: { order?: { txHash?: string }; side?: string; ada?: string; usd?: string }[] } };
      const t = Date.parse(o.ts ?? "");
      if (Number.isFinite(t) && (lastDecision === null || t > lastDecision)) lastDecision = t;
      if (o.txHash === CYCLE.open) {
        const e = o.decision?.legs?.map((l) => Number(l.expiry)).filter(Number.isFinite) ?? [];
        openExpiry = e.length ? Math.max(...e) : null;
      }
      if (o.txHash === CYCLE.arbitrage) {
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
export function useCycle(p: IFetcher | null, d: Deployment | null, venues: { minswap: string | null; sundae: string | null }, attempt = 0): CycleRead {
  const [read, setRead] = useState<CycleRead>({ cycle: null, error: null });
  const [log, setLog] = useState<string | null>(null);

  // The run record shows at once, before any chain read.
  useEffect(() => {
    let gone = false;
    fetch(DECISIONS_URL)
      .then((r) => (r.ok ? r.text() : ""), () => "")
      .then((text) => {
        if (gone) return;
        setLog(text);
        setRead((r) => (r.cycle?.from === "chain" ? r : { cycle: recordCycle(text), error: r.error }));
      });
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    if (!p || !d || log === null || (!venues.minswap && !venues.sundae)) return;
    let gone = false;
    (async () => {
      const roles = { before: CYCLE.before, open: CYCLE.open, sundae: CYCLE.returns.sundae, minswap: CYCLE.returns.minswap, merge: CYCLE.merge, arbitrage: CYCLE.arbitrage };
      // The provider's pacing (lib/provider.ts) keeps at most two requests in flight.
      const entries = await Promise.all(Object.entries(roles).map(async ([k, h]) => [k, await readTx(p, h)] as const));
      return cycleFrom(d, venues, Object.fromEntries(entries) as Record<Role, ChainTx>, log);
    })().then(
      (cycle) => !gone && setRead({ cycle, error: null }),
      (e) => !gone && setRead((r) => ({ cycle: r.cycle, error: errorText(e) })),
    );
    return () => {
      gone = true;
    };
  }, [p, d, log, venues.minswap, venues.sundae, attempt]);
  return read;
}
