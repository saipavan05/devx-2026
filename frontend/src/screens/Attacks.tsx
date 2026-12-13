// "Try to break it": the red-team report. Each attack opens a replay of the
// recorded attempt: what the attacker built, what the vault script did with
// it, and the unit test that pins the same rule. Nothing here is a live
// attack; the dialog says so and gives the time of the recorded run.
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useCalm } from "../ui/calm";
import type { RedTeam } from "../App";
import type { RedTeamAttempt } from "../lib/logs";
import { runTimes, when } from "../ui/format";
import { Hash } from "../ui/parts";
import { actionOf } from "../ui/sources";
import { Stamp, useText } from "../story/bits";
import { ACTOR_NAME, ATTACK_NOTES, VAULT_SOURCE_PATH, VAULT_SOURCE_URL } from "../story/record";
import { Count } from "../ui/fx";

export type UnitTests = { count: number; line: (name: string) => number | null } | null;

/** Red-team unit tests in the validator source: their names and lines. */
export function useUnitTests(): UnitTests {
  const src = useText(VAULT_SOURCE_URL);
  return useMemo(() => {
    if (!src) return null;
    const lines = new Map<string, number>();
    let count = 0;
    src.split("\n").forEach((l, i) => {
      const m = /^test ([a-z0-9_]+)/.exec(l);
      if (!m) return;
      lines.set(m[1]!, i + 1);
      if (m[1]!.startsWith("redteam_")) count++;
    });
    return { count, line: (n: string) => lines.get(n) ?? null };
  }, [src]);
}

/** Plain title of an attack, falling back to the report's own wording. */
export const attackTitle = (a: RedTeamAttempt) => ATTACK_NOTES[a.id]?.plain ?? a.attack;

/** The vault actions the red team attacked, in plain words. */
const ACTION_NAME: Record<string, string> = { Deposit: "Deposits", Withdraw: "Withdrawals", Merge: "Settling a trade", Arbitrage: "Arbitrage" };
const ONE_ACTION: Record<string, string> = { Deposit: "Deposit", Withdraw: "Withdrawal", Merge: "Settling a trade", Arbitrage: "Arbitrage" };

/** What each skipped stage would have tried, and why it was not staged. */
const SKIPPED: Record<string, string> = {
  "close-at-pushed-price": "valuing a trade at a price pushed just before it opened, which needs a staged price push that a live run does not make",
  legs: "the attacks on the orders themselves (paid to the agent, over the caps, priced outside the band and others), because an honest pair did not pass at that day's pool prices, so a tampered one would prove nothing",
};

export function Attacks({ redTeam, tests }: { redTeam: RedTeam | undefined; tests: UnitTests }) {
  const [open, setOpen] = useState<RedTeamAttempt | null>(null);

  if (redTeam === undefined) return <p className="quiet-line">Loading the red-team report.</p>;
  if (redTeam === null)
    return (
      <p className="quiet-line">
        No red-team report is served with this page. Run <code>off-chain/src/scripts/red-team.ts</code> to produce one.
      </p>
    );

  const { report, extras } = redTeam;
  const refused = report.attempts.length;
  const through = extras.notRefused.length;
  const groups = new Map<string, RedTeamAttempt[]>();
  for (const a of report.attempts) groups.set(actionOf(a.failingScript), [...(groups.get(actionOf(a.failingScript)) ?? []), a]);

  return (
    <section className="attacks-page" aria-labelledby="atk-title">
      <header className="atk-head">
        <div>
          <span className="eyebrow">Red team, live on preprod</span>
          <h2 id="atk-title">Try to break it</h2>
          <p>
            Our red-team script played a hostile agent, a stranger and depositors, and built each forbidden move as a real transaction against the live vault on preprod.{" "}
            {through === 0 ? "The vault script refused every one, so none reached the chain." : "Those the script refused never reached the chain."} Pick one to see how.
          </p>
        </div>
        <p className="atk-score" aria-label={`${refused + through} tried, ${refused} refused, ${through} got through`}>
          <span>
            <span className="atk-n tnum"><Count v={String(refused + through)} /></span> tried
          </span>
          <span>
            <span className="atk-n tnum"><Count v={String(refused)} /></span> refused
          </span>
          <span>
            <span className={`atk-n tnum${through ? " bad" : ""}`}>{through}</span> got through
          </span>
        </p>
      </header>

      {through > 0 && (
        <div className="atk-through" role="alert">
          <p className="atk-through-t">Attacks the vault did not refuse</p>
          <ul>
            {extras.notRefused.map((p) => (
              <li key={p.id}>
                <code>{p.id}</code> ({p.stage}): {p.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="atk-tiles">
        {[...groups.entries()].flatMap(([action, list]) =>
          list.map((a) => {
            const n = ATTACK_NOTES[a.id];
            return (
              <li key={a.id}>
                <button type="button" className="atk-tile" onClick={() => setOpen(a)} aria-haspopup="dialog">
                  <span className="atk-who">
                    {ONE_ACTION[action] ?? action}, by {n ? ACTOR_NAME[n.actor].toLowerCase() : "an attacker"}
                  </span>
                  <span className="atk-what">{attackTitle(a)}</span>
                  <span className="atk-rule">{n?.rule ?? a.guardrail}</span>
                  <span className="atk-go">Replay the attempt</span>
                </button>
              </li>
            );
          }),
        )}
      </ul>

      <div className="atk-foot">
        {extras.skipped.length > 0 && (
          <p>
            <strong>
              {extras.skipped.length} {extras.skipped.length === 1 ? "kind of attack was" : "kinds of attack were"} not tried live:
            </strong>{" "}
            {extras.skipped.map((s, i) => (
              <span key={s.id}>
                {i > 0 && "; "}
                {SKIPPED[s.id] ?? `${s.id}: ${s.reason.split("\n")[0]}`}
              </span>
            ))}
            .
          </p>
        )}
        {tests && (
          <p>
            The same rules, and many more, are pinned by <span className="tnum">{tests.count}</span> red-team unit tests in <code>{VAULT_SOURCE_PATH}</code>.
          </p>
        )}
        <p>
          The live run counts any failure of the vault script as a refusal; it does not check which rule failed, and a few attacks change more than one thing at once. The unit
          tests check each rule alone.
        </p>
        <p className="atk-src">
          <code>deployments/red-team-preprod.json</code>
          {extras.network && ` on ${extras.network}`}
          {runTimes(report.attempts, report.generatedAt) && `, ${runTimes(report.attempts, report.generatedAt)}`}
          {extras.vault && (
            <>
              , vault <Hash value={extras.vault} kind="address" label="vault address" head={14} />
            </>
          )}
        </p>
      </div>

      <AnimatePresence>{open && <Attempt key={open.id} a={open} tests={tests} onClose={() => setOpen(null)} />}</AnimatePresence>
    </section>
  );
}

const BEATS = 4;

const utc = (iso?: string) => (iso ? when(Date.parse(iso)) : null);

/** One recorded attempt, replayed in beats, ending on the script's refusal. */
export function Attempt({ a, tests, onClose }: { a: RedTeamAttempt; tests: UnitTests; onClose: () => void }) {
  const reduce = useCalm();
  const [beat, setBeat] = useState(reduce ? BEATS : 0);
  const panel = useRef<HTMLDivElement>(null);
  const n = ATTACK_NOTES[a.id];
  const action = actionOf(a.failingScript);
  const failed = /Spend\[\d+\] failed/.exec(a.reason)?.[0] ?? "script evaluation failed";
  const testLine = n?.test && tests ? tests.line(n.test) : null;

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    document.body.style.overflow = "hidden";
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      // Keep Tab inside the dialog.
      if (e.key === "Tab" && panel.current) {
        const f = [...panel.current.querySelectorAll<HTMLElement>("button, a[href]")];
        const first = f[0];
        const last = f[f.length - 1];
        if (!first || !last) return;
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    const t = reduce ? [] : [500, 1200, 1800, 2200].map((ms, i) => setTimeout(() => setBeat(i + 1), ms));
    return () => {
      t.forEach(clearTimeout);
      document.removeEventListener("keydown", key);
      document.body.style.overflow = "";
      back?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <svg width="0" height="0" aria-hidden="true" style={{ position: "absolute" }}>
        <filter id="ink">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="3" />
          <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.6 1.25" />
          <feComposite in="SourceGraphic" operator="in" />
        </filter>
      </svg>
      <motion.div
        ref={panel}
        className="attempt"
        role="dialog"
        aria-modal="true"
        aria-labelledby="attempt-title"
        tabIndex={-1}
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.24, ease: [0.16, 1, 0.3, 1] } }}
        exit={{ opacity: 0, y: 8, transition: { duration: 0.12 } }}
      >
        <header className="attempt-head">
          <p className="attempt-kicker">{n ? ACTOR_NAME[n.actor] : "Attacker"} tries</p>
          <h3 id="attempt-title">{attackTitle(a)}</h3>
          <button type="button" className="x" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="attempt-run">
          <ol className="beats" aria-live="polite">
            <li className={beat >= 1 ? "on" : ""}>Built against the live vault{n?.when ? `, ${n.when}` : ""}</li>
            <li className={beat >= 2 ? "on" : ""}>
              Handed to the vault script as <code>{a.failingScript}</code>
            </li>
            <li className={beat >= 3 ? "on bad" : ""}>
              The script fails: <code>{failed}</code>
            </li>
          </ol>
          <div className="stamp-slot" aria-hidden={beat < BEATS}>
            <AnimatePresence>
              {beat >= BEATS && (
                <motion.div
                  initial={reduce ? false : { opacity: 0, scale: 1.12, rotate: -9 }}
                  animate={{ opacity: 1, scale: 1, rotate: -7 }}
                  transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
                >
                  <Stamp kind="no" big>
                    Refused
                  </Stamp>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        <dl className="attempt-facts">
          {n && (
            <div>
              <dt>What it tried</dt>
              <dd>{n.tried}</dd>
            </div>
          )}
          <div>
            <dt>The rule that stops it</dt>
            <dd>{n?.rule ?? a.guardrail}</dd>
          </div>
          <div>
            <dt>Refused by</dt>
            <dd>
              The vault script, in its rules for <strong>{(ACTION_NAME[action] ?? action).toLowerCase()}</strong>. The transaction never reached the chain, so the vault is unchanged and there is no transaction to open.
            </dd>
          </div>
          {n && (
            <div>
              <dt>Unit test of the same rule</dt>
              <dd>
                {n.test ? (
                  <>
                    <code>{n.test}</code> in <code>{VAULT_SOURCE_PATH}</code>
                    {testLine ? <>, line {testLine}</> : null}
                  </>
                ) : (
                  <>No unit test makes this exact move; the live run shows only that the script refused it.</>
                )}
              </dd>
            </div>
          )}
          <div>
            <dt>Recorded</dt>
            <dd>{utc(a.ts) ?? "time not in the report"}, red-team run on preprod</dd>
          </div>
        </dl>
        <p className="attempt-note">
          The live run counts any failure of the vault script as a refusal; it does not check which rule failed. {n?.test ? "The unit test checks this rule alone." : ""}
        </p>
      </motion.div>
    </motion.div>
  );
}
