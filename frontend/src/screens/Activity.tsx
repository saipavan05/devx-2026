import { useState } from "react";
import { FileLoader } from "./FileLoader";
import { units, when } from "../ui/format";
import { Hash, Nums, State } from "../ui/parts";
import { parseDecisions, type Decision, type DeploymentExtras } from "../ui/sources";
import { legPoint, poolsFromSnapshot, type VenueId } from "../ui/curves";
import { CYCLE, LATEST, type CycleRecord } from "../story/record";

/** The runs whose logs are served, newest first. */
const RUNS: CycleRecord[] = [LATEST, CYCLE];

const KIND: Record<string, string> = {
  open: "Opened a window",
  merge: "Merged returns",
  cancel: "Cancelled legs",
  arbitrage: "Arbitrage",
  hold: "Held",
  place: "Placed",
  reclaim: "Reclaimed",
  none: "No trade",
};

const dayOf = (ts: string) => new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export type Group = { e: Decision; n: number; from: string };

/** Runs of the same "no trade" decision with the same reason, one after another, as one item: the latest, a count and the first time. */
export function groupRepeats(entries: Decision[]): Group[] {
  const out: Group[] = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    const same = last && e.kind === "none" && last.e.kind === "none" && !e.tx && !e.error && plainReason(e.reason) === plainReason(last.e.reason);
    if (same) {
      last.n += 1;
      if (e.ts < last.from) last.from = e.ts;
      if (e.ts > last.e.ts) last.e = e;
    } else out.push({ e, n: 1, from: e.ts });
  }
  return out;
}

/** Log reasons carry raw lovelace and epoch milliseconds; say them as ADA and UTC times. */
export function plainReason(r: string): string {
  return r
    .replace(/\b(\d+) lovelace\b/g, (_, n: string) => `${units(BigInt(n), 2)} ADA`)
    .replace(/\b1[6-9]\d{11}\b/g, (ms) => when(Number(ms)));
}

const VENUE: Record<string, string> = { minswap: "Minswap V2", sundae: "SundaeSwap v4" };

export function Activity({ extras }: { extras: DeploymentExtras }) {
  const [run, setRun] = useState<CycleRecord>(LATEST);
  const [entries, setEntries] = useState<Decision[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [showDry, setShowDry] = useState(false);

  const load = (t: string, from: string) => {
    const r = parseDecisions(t);
    setEntries(r.entries);
    setErrors(r.errors);
    setSource(from);
    setMissing(false);
  };

  // A served run log can carry lines from earlier days; show the run's own day.
  const ofRun = (entries ?? []).filter((e) => source !== run.log || dayOf(e.ts) === run.day);
  const other = (entries?.length ?? 0) - ofRun.length;
  const shown = groupRepeats(ofRun.filter((e) => showDry || !e.dryRun).slice().reverse());
  const dry = ofRun.filter((e) => e.dryRun).length;
  const sent = ofRun.filter((e) => e.tx && !e.dryRun).length;
  const failed = ofRun.filter((e) => e.error).length;
  const declined = ofRun.filter((e) => e.kind === "none").length;

  return (
    <section className="section" aria-labelledby="act-title">
      <div className="section-head section-head-row">
        <div>
          <h1 id="act-title" className="h2">
            Agent activity
          </h1>
          <p className="section-sub">
            The agent's own decision log from each preprod run, newest first: what it saw, what it decided, including when it chose not to trade, and the transaction it sent. The
            vault script checked each transaction; this log is the agent's account, and each hash links to the chain.
          </p>
        </div>
        <FileLoader url={run.log} onText={load} onError={(e) => setErrors([e])} onMissing={() => setMissing(true)} />
      </div>

      <div className="seg run-pick" role="group" aria-label="Which run">
        {RUNS.map((r) => (
          <button
            key={r.day}
            type="button"
            className={`seg-btn${r === run ? " on" : ""}`}
            aria-pressed={r === run}
            onClick={() => {
              setEntries(null);
              setErrors([]);
              setRun(r);
            }}
          >
            {r.day}
            {r === LATEST ? ", live run" : ""}
          </button>
        ))}
      </div>

      {missing && !entries && (
        <State kind="empty" title="No agent log is served here">
          The agent writes one JSON line per decision (<code>AGENT_LOG</code>). Open a log file to see its timeline.
        </State>
      )}
      {!missing && !entries && errors.length === 0 && <State kind="loading" title="Loading the agent log" />}
      {errors.length > 0 && (
        <State kind="error" title={`${errors.length} line${errors.length === 1 ? "" : "s"} could not be read`}>
          <ul className="plain-list">
            {errors.slice(0, 5).map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </State>
      )}

      {entries && (
        <>
          <div className="toolbar">
            <p className="toolbar-sum">
              <span className="num">{ofRun.length}</span> decisions in <code>{source}</code>: <span className="num">{sent}</span> transactions sent,{" "}
              {declined > 0 && (
                <>
                  <span className="num">{declined}</span> with no trade,{" "}
                </>
              )}
              <span className="num">{failed}</span> not confirmed, <span className="num">{dry}</span> dry runs.
              {other > 0 && ` The file also holds ${other} lines from other days, before this run; they are left out here.`}
            </p>
            <label className="switch">
              <input type="checkbox" checked={showDry} onChange={(e) => setShowDry(e.target.checked)} />
              <span>Show dry runs</span>
            </label>
          </div>
          {shown.length === 0 ? (
            <State kind="empty" title="Nothing to show">
              Every decision in this log is a dry run. Turn on "Show dry runs" to see them.
            </State>
          ) : (
            <ol className="timeline">
              {shown.map((g, i) => (
                <Item key={`${g.e.ts}-${i}`} g={g} sundaeFee={extras.sundae?.feeBps ?? null} />
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}

const clock = (ts: string) => new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZone: "UTC" });

function Item({ g, sundaeFee }: { g: Group; sundaeFee: bigint | null }) {
  const e = g.e;
  const pools = poolsFromSnapshot(e.pools, sundaeFee);
  const t = new Date(e.ts);
  const valid = !Number.isNaN(t.getTime());
  const tone = e.error ? "bad" : e.dryRun ? "dry" : e.tx ? "sent" : "note";
  return (
    <li className={`tl tl-${tone}`}>
      <div className="tl-time num">
        <time dateTime={e.ts}>{valid ? clock(e.ts) : e.ts}</time>
        {valid && <span>{t.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })} UTC</span>}
      </div>
      <div className="tl-dot" aria-hidden="true" />
      <div className="tl-body">
        <p className="tl-head">
          <span className="tl-kind">{KIND[e.kind] ?? e.kind}</span>
          {g.n > 1 && (
            <span className="tag">
              {g.n} times, {clock(g.from)} to {clock(e.ts)}
            </span>
          )}
          {e.dryRun && <span className="tag">Dry run</span>}
          {e.error && <span className="tag tag-bad">Not confirmed</span>}
          {e.tx && !e.error && !e.dryRun && <span className="tag tag-ok">Sent</span>}
        </p>
        <p className="tl-reason">{plainReason(e.reason)}</p>
        {e.legs.length > 0 && (
          <ul className="legs">
            {e.legs.map((l, i) => {
              const pool = pools[l.venue as VenueId];
              const p = pool ? legPoint(pool, l) : null;
              return (
                <li key={i}>
                  <span className="leg-venue">{VENUE[l.venue] ?? l.venue}</span>
                  <span>
                    <Nums text={`Sells ${units(l.offer, 2)} ${l.adaIn ? "ADA" : "tUSD"} for at least ${units(l.minReceive, 2)} ${l.adaIn ? "tUSD" : "ADA"}`} />
                  </span>
                  {p && (
                    <span className="leg-gap" title="The limit against what the venue's pool paid for this size, from the pool reserves in the agent's log">
                      <span className="num">
                        {p.gapPct >= 0 ? "+" : "−"}
                        {Math.abs(p.gapPct).toFixed(2)}%
                      </span>{" "}
                      vs pool
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {e.guaranteed && (e.guaranteed.ada > 0n || e.guaranteed.token > 0n) && (
          <p className="tl-meta">
            <Nums text={`If both legs fill at their limits, the vault gains at least ${units(e.guaranteed.ada, 2)} ADA and ${units(e.guaranteed.token, 2)} tUSD.`} />
          </p>
        )}
        {e.profit && (
          <p className="tl-meta">
            <Nums text={`Profit kept in the vault: ${units(e.profit.amount, 2)} ${e.profit.asset === "ada" ? "ADA" : "tUSD"}.`} />
          </p>
        )}
        {e.error && <p className="tl-error">{e.error}</p>}
        {e.tx && (
          <p className="tl-tx">
            <Hash value={e.tx} kind="tx" label="transaction" head={12} tail={8} />
          </p>
        )}
      </div>
    </li>
  );
}
