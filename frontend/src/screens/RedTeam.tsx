import { useState } from "react";
import { motion } from "motion/react";
import { parseRedTeam, type RedTeamReport } from "../lib/logs";
import { FileLoader } from "./FileLoader";
import { runTimes } from "../ui/format";
import { Hash, State } from "../ui/parts";
import { actionOf, redTeamExtras, type RedTeamExtras } from "../ui/sources";

const REPORT_URL = "/deployments/red-team-preprod.json";

/** The report writes thousands with a space ("1 000 000"); the page uses commas. */
const commas = (t: string) => t.replace(/(\d) (?=\d{3}\b)/g, "$1,");

export function RedTeam() {
  const [report, setReport] = useState<{ r: RedTeamReport; x: RedTeamExtras; source: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  const load = (t: string, source: string) => {
    try {
      setReport({ r: parseRedTeam(t), x: redTeamExtras(t), source });
      setError(null);
      setMissing(false);
    } catch (e) {
      setReport(null);
      setError((e as Error).message);
    }
  };

  return (
    <section className="section" aria-labelledby="rt-title">
      <div className="section-head section-head-row">
        <div>
          <h1 id="rt-title" className="h2">
            Red team
          </h1>
          <p className="section-sub">
            Our red-team script played a hostile agent, a stranger and depositors and tried forbidden moves against the live vault. Each attempt is a real transaction built against the vault script; a refusal means
            the script failed evaluation, so nothing was submitted.
          </p>
        </div>
        <FileLoader url={REPORT_URL} onText={load} onError={setError} onMissing={() => setMissing(true)} />
      </div>

      {missing && !report && (
        <State kind="empty" title="No red-team report is served here">
          Run the red-team script (<code>off-chain/src/scripts/red-team.ts</code>) and open its JSON report.
        </State>
      )}
      {error && (
        <State kind="error" title="This file is not a red-team report">
          {error}
        </State>
      )}
      {!missing && !report && !error && <State kind="loading" title="Loading the red-team report" />}
      {report && <Board {...report} />}
    </section>
  );
}

function Board({ r, x, source }: { r: RedTeamReport; x: RedTeamExtras; source: string }) {
  const groups = new Map<string, RedTeamReport["attempts"]>();
  for (const a of r.attempts) groups.set(actionOf(a.failingScript), [...(groups.get(actionOf(a.failingScript)) ?? []), a]);
  const refused = r.attempts.length;
  const notRefused = x.notRefused.length;
  const tried = refused + notRefused;

  return (
    <>
      <div className="score">
        <div className="score-main">
          <RefusalRing refused={refused} notRefused={notRefused} />
          <div>
            <p className="score-big fig">
              <span className={notRefused ? "bad" : "live"}>{refused}</span>
              <span className="of"> of </span>
              {tried}
            </p>
            <p className="score-label">attacks refused by the vault script</p>
          </div>
        </div>
        <dl className="score-facts">
          <div>
            <dt>Not refused</dt>
            <dd className={`num ${notRefused ? "bad" : ""}`}>{notRefused}</dd>
          </div>
          <div>
            <dt>Not tried live</dt>
            <dd className="num">{x.skipped.length}</dd>
          </div>
          <div>
            <dt>Vault actions attacked</dt>
            <dd className="num">{groups.size}</dd>
          </div>
        </dl>
        <div className="score-src">
          <p>
            <code>{source}</code>
            {x.network && ` on ${x.network}`}
            {runTimes(r.attempts, r.generatedAt) && `, ${runTimes(r.attempts, r.generatedAt)}`}
          </p>
          {x.vault && (
            <p className="score-vault">
              Vault <Hash value={x.vault} kind="address" label="vault address" head={14} />
            </p>
          )}
          {x.stages.length > 0 && (
            <p>
              Stages of the vault's life covered:{" "}
              {x.stages.map((s) => (
                <span key={s} className="tag">
                  {s}
                </span>
              ))}
            </p>
          )}
        </div>
      </div>

      {notRefused > 0 && (
        <State kind="error" title="Attacks the vault did not refuse">
          <ul className="plain-list">
            {x.notRefused.map((p) => (
              <li key={p.id}>
                <code>{p.id}</code> ({p.stage}): {p.reason}
              </li>
            ))}
          </ul>
        </State>
      )}

      <div className="attack-groups">
        {[...groups.entries()].map(([action, list]) => (
          <div className="attack-group" key={action}>
            <h2 className="h3">
              <code className="action">{action}</code>
              <span className="count tnum">{list.length} refused</span>
            </h2>
            <ul className="attacks">
              {list.map((a) => (
                <li key={a.id} className="attack">
                  <span className="attack-mark" aria-label="Refused" />
                  <div>
                    <p className="attack-name">{commas(a.attack)}</p>
                    <p className="attack-rule">{commas(a.guardrail)}</p>
                    <details className="attack-why">
                      <summary>Script trace</summary>
                      <p>
                        <code>{a.failingScript}</code>
                      </p>
                      <pre>{a.reason}</pre>
                    </details>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {x.skipped.length > 0 && (
        <div className="skipped">
          <h2 className="h3">Attacks not tried live in this run</h2>
          <ul className="plain-list">
            {x.skipped.map((p) => (
              <li key={p.id}>
                <code>{p.id}</code> <span className="muted">({p.stage})</span>: {p.reason.split("\n")[0]}
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="caveat">
        The run counts a vault script failure as the attack refused. It does not check which rule failed, and a few attacks change more than one thing at once.
      </p>
    </>
  );
}

/** One segment per attack tried: refused, or not refused (red). Stages not staged are listed, not drawn. */
function RefusalRing({ refused, notRefused }: { refused: number; notRefused: number }) {
  const segs = [...Array(refused).fill("ok"), ...Array(notRefused).fill("bad")] as ("ok" | "bad")[];
  const n = Math.max(1, segs.length);
  const c = 44;
  const r = 36;
  const gap = 4; // degrees
  const arc = (i: number) => {
    const a0 = (i * 360) / n + gap / 2;
    const a1 = ((i + 1) * 360) / n - gap / 2;
    const p = (a: number) => `${(c + r * Math.sin((a * Math.PI) / 180)).toFixed(2)} ${(c - r * Math.cos((a * Math.PI) / 180)).toFixed(2)}`;
    return `M ${p(a0)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${p(a1)}`;
  };
  return (
    <svg viewBox="0 0 88 88" width="88" height="88" className="refusal-ring" aria-hidden="true">
      {segs.map((k, i) => (
        <motion.path
          key={i}
          d={arc(i)}
          className={`seg-${k}`}
          initial={{ pathLength: 0, opacity: 0 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: 0.35, delay: 0.1 + i * 0.05, ease: [0.16, 1, 0.3, 1] }}
        />
      ))}
    </svg>
  );
}
