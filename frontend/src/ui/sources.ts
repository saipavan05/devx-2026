// Readers for the extra fields of the deployment file, the agent's decision
// log and the red-team report: the parts the screens show that src/lib's
// parsers leave out. Unknown or missing fields give null, never a guess.
import { parseActivityLog } from "../lib/logs";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const big = (v: unknown): bigint | null => {
  if (typeof v === "number" && Number.isInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^-?\d+$/.test(v)) return BigInt(v);
  return null;
};
const asset = (v: unknown) => {
  const o = obj(v);
  const policy = str(o?.policy);
  return policy && typeof o?.name === "string" ? { policy, name: o.name as string } : null;
};

// --- Deployment file extras ---------------------------------------------------------

export type MinswapVenue = { orderAddress: string; lpAsset: { policy: string; name: string } };
export type SundaeVenue = { orderAddress: string; poolNft: { policy: string; name: string }; priceNum: bigint; priceDen: bigint; feeBps: bigint };

export type DeploymentExtras = {
  minswap: MinswapVenue | null;
  sundae: SundaeVenue | null;
  firstDeposit: { lovelace: bigint; token: bigint; shares: bigint } | null;
  txs: { name: string; hash: string }[];
  deployedAt: string | null;
  orderBookAddress: string | null;
  settingsAddress: string | null;
};

export const NO_EXTRAS: DeploymentExtras = { minswap: null, sundae: null, firstDeposit: null, txs: [], deployedAt: null, orderBookAddress: null, settingsAddress: null };

export function deploymentExtras(raw: unknown): DeploymentExtras {
  const o = obj(raw);
  if (!o) return NO_EXTRAS;
  const venues = obj(o.venues);
  const m = obj(venues?.minswap);
  const s = obj(venues?.sundae);
  const lp = asset(m?.lpAsset);
  const nft = asset(s?.poolNft);
  const [pn, pd, fee] = [big(s?.priceNum), big(s?.priceDen), big(s?.feeBps)];
  const fd = obj(o.firstDeposit);
  const [fa, ft, fs] = [big(fd?.lovelace), big(fd?.token), big(fd?.shares)];
  const txs = Object.entries(obj(o.txs) ?? {}).flatMap(([name, h]) => (str(h) && /^[0-9a-f]{64}$/.test(h as string) ? [{ name, hash: h as string }] : []));
  return {
    minswap: m && lp && str(m.orderAddress) ? { orderAddress: m.orderAddress as string, lpAsset: lp } : null,
    sundae: s && nft && str(s.orderAddress) && pn && pd && fee !== null ? { orderAddress: s.orderAddress as string, poolNft: nft, priceNum: pn, priceDen: pd, feeBps: fee } : null,
    firstDeposit: fa && ft !== null && fs ? { lovelace: fa, token: ft, shares: fs } : null,
    txs,
    deployedAt: str(o.deployedAt),
    orderBookAddress: str(o.orderBookAddress),
    settingsAddress: str(o.settingsAddress),
  };
}

export function deploymentExtrasText(text: string): DeploymentExtras {
  try {
    return deploymentExtras(JSON.parse(text));
  } catch {
    return NO_EXTRAS;
  }
}

// --- Agent decision log -------------------------------------------------------------

export type Leg = { venue: string; adaIn: boolean; offer: bigint; minReceive: bigint; batcherFee: bigint | null };

export type Decision = {
  ts: string;
  kind: string;
  reason: string;
  dryRun: boolean;
  tx: string | null;
  error: string | null;
  legs: Leg[];
  /** Net the paired limits lock in if both legs fill, for an Open. */
  guaranteed: { ada: bigint; token: bigint } | null;
  /** Arbitrage profit and its asset. */
  profit: { amount: bigint; asset: "ada" | "token" } | null;
  /** The vault's pool when the agent decided. */
  vault: { ada: bigint; token: bigint } | null;
  /** The venue pools the agent read for this decision, from its snapshot. */
  pools: SnapshotPools;
};

/** Pool reserves as the agent logged them; Sundae's fee is not in the log (it comes from the deployment file). */
export type SnapshotPools = {
  minswap: { lovelace: bigint; token: bigint; feeBps: bigint } | null;
  sundae: { lovelace: bigint; token: bigint; priceNum: bigint; priceDen: bigint } | null;
};

const NO_POOLS: SnapshotPools = { minswap: null, sundae: null };

function snapshotPools(snap: Obj | null): SnapshotPools {
  const m = obj(snap?.minswap);
  const s = obj(snap?.sundae);
  const [ma, mu, mf] = [big(m?.reserveAda), big(m?.reserveUsd), big(m?.fee)];
  const [sa, su] = [big(s?.reserveAda), big(s?.reserveUsd)];
  const ratio = typeof s?.price === "string" ? /^(\d+)\/(\d+)$/.exec(s.price) : null;
  return {
    minswap: ma !== null && mu !== null && mf !== null ? { lovelace: ma, token: mu, feeBps: mf } : null,
    sundae: sa !== null && su !== null && ratio && ratio[2] !== "0" ? { lovelace: sa, token: su, priceNum: BigInt(ratio[1]!), priceDen: BigInt(ratio[2]!) } : null,
  };
}

function decision(o: Obj): Decision | null {
  const ts = str(o.ts);
  const d = obj(o.decision);
  const reason = str(o.reason) ?? str(d?.reason);
  if (!ts || !reason) return null;
  if (typeof o.decision === "string") {
    // The plain format of src/lib/logs: {ts, decision, reason, tx?}
    return { ts, kind: o.decision, reason, dryRun: false, tx: str(o.tx), error: null, legs: [], guaranteed: null, profit: null, vault: null, pools: NO_POOLS };
  }
  if (!d || !str(d.kind)) return null;
  const legs = (Array.isArray(d.legs) ? d.legs : []).flatMap((l): Leg[] => {
    const x = obj(l);
    const [offer, minReceive] = [big(x?.offer), big(x?.minReceive)];
    return x && str(x.venue) && offer !== null && minReceive !== null
      ? [{ venue: x.venue as string, adaIn: x.direction === "adaToUsd", offer, minReceive, batcherFee: big(x.batcherFee) }]
      : [];
  });
  const [ga, gu] = [big(d.guaranteedAda), big(d.guaranteedUsd)];
  const profit = big(d.profit);
  const snap = obj(o.snapshot);
  const v = obj(snap?.vault);
  const [va, vu] = [big(v?.ada), big(v?.usd)];
  return {
    ts,
    kind: d.kind as string,
    reason,
    dryRun: o.dryRun === true,
    tx: str(o.txHash) ?? str(o.tx),
    error: str(o.error),
    legs,
    guaranteed: ga !== null && gu !== null ? { ada: ga, token: gu } : null,
    profit: profit !== null ? { amount: profit, asset: d.profitAsset === "ada" ? "ada" : "token" } : null,
    vault: va !== null && vu !== null ? { ada: va, token: vu } : null,
    pools: snapshotPools(snap),
  };
}

/** Both log formats, one JSON object per line; bad lines are reported, not fatal. */
export function parseDecisions(text: string): { entries: Decision[]; errors: string[] } {
  const entries: Decision[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === "") return;
    let d: Decision | null = null;
    try {
      const o = obj(JSON.parse(line));
      d = o ? decision(o) : null;
    } catch {
      // reported below
    }
    if (d) entries.push(d);
    else {
      // Defer to the plain parser for its own wording of the problem.
      const plain = parseActivityLog(line);
      errors.push(`line ${i + 1}: ${plain.errors[0]?.replace(/^line 1: /, "") ?? "not a decision"}`);
    }
  });
  return { entries, errors };
}

// --- Red-team report extras ---------------------------------------------------------

export type RedTeamExtras = {
  network: string | null;
  vault: string | null;
  stages: string[];
  skipped: { id: string; stage: string; reason: string }[];
  notRefused: { id: string; stage: string; reason: string }[];
};

const problems = (v: unknown) =>
  (Array.isArray(v) ? v : []).flatMap((p) => {
    const o = obj(p);
    return o && str(o.id) ? [{ id: o.id as string, stage: str(o.stage) ?? "", reason: str(o.reason) ?? "" }] : [];
  });

export function redTeamExtras(text: string): RedTeamExtras {
  let o: Obj | null = null;
  try {
    o = obj(JSON.parse(text));
  } catch {
    // the main parser reports it
  }
  return {
    network: str(o?.network),
    vault: str(o?.vault),
    stages: Array.isArray(o?.stages) ? (o!.stages as unknown[]).flatMap((s) => (str(s) ? [s as string] : [])) : [],
    skipped: problems(o?.skipped),
    notRefused: problems(o?.notRefused),
  };
}

/** "vault.spend(Deposit)" -> "Deposit"; anything else unchanged. */
export const actionOf = (failingScript: string) => /\(([^)]+)\)/.exec(failingScript)?.[1] ?? failingScript;
