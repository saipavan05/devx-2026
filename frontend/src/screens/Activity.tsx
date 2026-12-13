import { useState } from "react";
import { FileLoader } from "./FileLoader";
import { units, when } from "../ui/format";
import { Hash, Nums, State } from "../ui/parts";
import { parseDecisions, type Decision, type DeploymentExtras } from "../ui/sources";
import { legPoint, poolsFromSnapshot, type VenueId } from "../ui/curves";

const LOG_URL = "/logs/agent-decisions.jsonl";

const KIND: Record<string, string> = {
  open: "Opened a window",
  merge: "Merged returns",
  cancel: "Cancelled legs",
  arbitrage: "Arbitrage",
  hold: "Held",
  place: "Placed",
  reclaim: "Reclaimed",
};

/** Log reasons carry raw lovelace and epoch milliseconds; say them as ADA and UTC times. */
export function plainReason(r: string): string {
  return r
    .replace(/\b(\d+) lovelace\b/g, (_, n: string) => `${units(BigInt(n), 2)} ADA`)
    .replace(/\b1[6-9]\d{11}\b/g, (ms) => when(Number(ms)));
}

const VENUE: Record<string, string> = { minswap: "Minswap V2", sundae: "SundaeSwap v4" };

export function Activity({ extras }: { extras: DeploymentExtras }) {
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

  const shown = (entries ?? []).filter((e) => showDry || !e.dryRun).slice().reverse();
  const dry = (entries ?? []).filter((e) => e.dryRun).length;
  const sent = (entries ?? []).filter((e) => e.tx && !e.dryRun).length;
  const failed = (entries ?? []).filter((e) => e.error).length;

  return (
    <section className="section" aria-labelledby="act-title">
      <div className="section-head section-head-row">
        <div>
          <h1 id="act-title" className="h2">
            Agent activity
          </h1>
          <p className="section-sub">
            The agent's own decision log from the final preprod run (<code>off-chain/agent-decisions.jsonl</code>): what it saw, what it decided and the transaction it sent. The
            vault script checked each transaction; this log is the agent's account, and each hash links to the chain.
          </p>
        </div>
        <FileLoader url={LOG_URL} onText={load} onError={(e) => setErrors([e])} onMissing={() => setMissing(true)} />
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
              <span className="num">{entries.length}</span> decisions in <code>{source}</code>: <span className="num">{sent}</span> transactions sent, <span className="num">{failed}</span> not
              confirmed, <span className="num">{dry}</span> dry runs.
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
              {shown.map((e, i) => (
                <Item key={`${e.ts}-${i}`} e={e} sundaeFee={extras.sundae?.feeBps ?? null} />
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}

function Item({ e, sundaeFee }: { e: Decision; sundaeFee: bigint | null }) {
  const pools = poolsFromSnapshot(e.pools, sundaeFee);
  const t = new Date(e.ts);
  const valid = !Number.isNaN(t.getTime());
  const tone = e.error ? "bad" : e.dryRun ? "dry" : e.tx ? "sent" : "note";
  return (
    <li className={`tl tl-${tone}`}>
      <div className="tl-time num">
        <time dateTime={e.ts}>{valid ? t.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZone: "UTC" }) : e.ts}</time>
        {valid && <span>{t.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })} UTC</span>}
      </div>
      <div className="tl-dot" aria-hidden="true" />
      <div className="tl-body">
        <p className="tl-head">
          <span className="tl-kind">{KIND[e.kind] ?? e.kind}</span>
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
