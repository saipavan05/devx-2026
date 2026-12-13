import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import type { Live, Section } from "../App";
import type { RedTeamAttempt } from "../lib/logs";
import { bpsPct, duration, explorerUrl, price, signed, tokenPer1000Ada, units, vaultStatus, when, shareAmt } from "../ui/format";
import { changeRule, ONE_KEY_NOTE, oneKey, TUSD_SOURCE } from "../ui/copy";
import { Icon } from "../ui/parts";
import { Count, usePointerFx, useReveal } from "../ui/fx";
import { Stamp, type Limits } from "../story/bits";
import { CYCLE, LATEST, SIM_SALES, TRADES_DAY, type CycleRecord } from "../story/record";
import { gains, totalGains, type CycleRead } from "../story/cycle";
import { Attacks, attackTitle, Attempt } from "./Attacks";
import { Cockpit } from "./Cockpit";
import { Replay, type Run } from "./Replay";

type Props = { live: Live; focus: Section | undefined };

/** Scroll to a home section without changing the route. */
export const goTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

export function Home({ live, focus }: Props) {
  const [run, setRun] = useState<Run>("f2");
  const [attempt, setAttempt] = useState<RedTeamAttempt | null>(null);
  useReveal("main");
  usePointerFx();

  // Scroll again once the sections above have their content, so a fresh deep link lands.
  const ready = (live.data !== null || live.read.error !== null) && live.redTeam !== undefined && (live.cycle.cycle !== null || live.cycle.error !== null);
  useEffect(() => {
    if (focus) requestAnimationFrame(() => document.getElementById(focus)?.scrollIntoView({ block: "start" }));
  }, [focus, ready]);

  const openAttempt = (id: string) => {
    const a = live.redTeam?.report.attempts.find((x) => x.id === id);
    if (a) setAttempt(a);
  };

  return (
    <>
      <Hero live={live} />
      <Replay read={live.cycle} limits={live.limits?.s ?? null} extras={live.extras} run={run} onRun={setRun} onRetry={live.retry} />
      <CannotDo live={live} onAttempt={openAttempt} />
      <div className="block" id="break">
        <Attacks redTeam={live.redTeam} tests={live.tests} />
      </div>
      <IfYouDeposit live={live} />
      <ProofCards live={live} />
      <CheckIndex live={live} />
      <AnimatePresence>{attempt && <Attempt key={attempt.id} a={attempt} tests={live.tests} onClose={() => setAttempt(null)} />}</AnimatePresence>
    </>
  );
}

// --- Hero ---------------------------------------------------------------------------

function Hero({ live }: { live: Live }) {
  const all = totalGains([live.latest.cycle, live.cycle.cycle]);
  const rt = live.redTeam;
  const refused = rt ? rt.report.attempts.length : null;
  const tried = rt ? rt.report.attempts.length + rt.extras.notRefused.length : null;
  const sundae = live.extras.sundae;

  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-copy">
        <span className="eyebrow">Vault on Cardano preprod</span>
        <h1 id="hero-title">
          A trading agent trades your deposit in the vault. <span className="h1-ink">The Cardano script keeps it within guardrails.</span>
        </h1>
        <p className="lede">
          Deposit ADA and tUSD, and the agent trades the pool on your behalf. Gains raise the value of your share, which you can withdraw whenever no trade is in progress, and the
          vault's script checks every trade against the guardrails written on chain.
        </p>
        <ol className="flow-strip" aria-label="How it works">
          <li className="flow-pool">
            <svg viewBox="0 0 40 40" aria-hidden="true">
              <ellipse cx="20" cy="14" rx="10" ry="4" />
              <path d="M10 14v6c0 2.2 4.5 4 10 4s10-1.8 10-4v-6M10 20v6c0 2.2 4.5 4 10 4s10-1.8 10-4v-6" />
            </svg>
            <b>You deposit ADA and tUSD</b>
            <small>and receive shares of the pool</small>
          </li>
          <li className="flow-agent">
            <svg viewBox="0 0 40 40" aria-hidden="true">
              <circle cx="20" cy="20" r="5" />
              <path d="M20 7v5M20 28v5M7 20h5M28 20h5" />
            </svg>
            <b>The agent trades for the pool</b>
            <small>Minswap, SundaeSwap, order book</small>
          </li>
          <li className="flow-script">
            <svg viewBox="0 0 40 40" aria-hidden="true">
              <path d="M20 6l12 5v8c0 8-5.4 13-12 15-6.6-2-12-7-12-15v-8z" />
              <path d="M14.5 20.5l4 4 7-8" />
            </svg>
            <b>The script checks every trade</b>
            <small>Value leaves only in orders that pay the vault</small>
          </li>
        </ol>
        <p className="lede lede-short">
          On this demo one test key is the agent, can change the limits at once and collects the fee.{" "}
          <strong className="lede-note">The agent is rule-based and ready to take an AI model; it is not running now.</strong>
        </p>

        <div className="results" aria-labelledby="results-title">
          <h2 id="results-title" className="results-h">
            What it has done on preprod
          </h2>
          <RunResults title={`${LATEST.day}, live run`} rec={LATEST} read={live.latest} onRetry={live.retry}>
            On {LATEST.day.replace(/ \d{4}$/, "")} the team's simulator made the price gap: it sold{" "}
            {SIM_SALES.map((x, i) => (
              <span key={x.hash}>
                {i > 0 && ", then "}
                <a href={explorerUrl("tx", x.hash)} target="_blank" rel="noreferrer" aria-label={`${x.label}, on Cardanoscan`}>
                  {x.label.replace(/^Simulator sale, /, "")}
                </a>
              </span>
            ))}{" "}
            into the team's Minswap pool.
          </RunResults>
          <RunResults title={CYCLE.day} rec={CYCLE} read={live.cycle} onRetry={live.retry} />
          <ul className="results-list">
            <li>
              <span className="res-num script tnum">
                <Stamp kind="no">Refused</Stamp>
                {refused !== null && tried !== null ? <><Count v={String(refused)} /> of {tried}</> : rt === null ? "no report" : "…"}
              </span>
              <span className="res-what">attacks on the live vault, refused by its script</span>
              <a className="res-link" href="#break" onClick={(e) => (e.preventDefault(), goTo("break"))}>
                Try to break it
              </a>
            </li>
          </ul>
          {all && (
            <p className="results-note">
              Arbitrage earns by buying where a price is low and selling where it is high, and in doing so it brings prices on different venues into line and fills
              orders left waiting. Over both runs the four trades added <strong className="gain tnum">{signed(all.lovelace)} ADA</strong> and{" "}
              <strong className="gain tnum">{signed(all.token)} tUSD</strong> to the vault,{" "}
              {live.cycle.cycle?.from === "chain" && live.latest.cycle?.from === "chain" ? "read from the transactions on chain." : <FromRecord />}
            </p>
          )}
        </div>

        <div className="hero-actions" id="hero-actions">
          <a className="btn btn-primary btn-lg" href="#deposit">
            Deposit
          </a>
          <a className="btn btn-outline btn-lg" href="#withdraw">
            Withdraw
          </a>
          <a className="text-link" href="#limits" onClick={(e) => (e.preventDefault(), goTo("limits"))}>
            What the agent cannot do
          </a>
          <a className="text-link" href="#if-you-deposit" onClick={(e) => (e.preventDefault(), goTo("if-you-deposit"))}>
            If you deposit: risks, fees, exits
          </a>
        </div>
        <p className="results-note disclose">
          On preprod the team created tUSD and seeded both pools
          {sundae ? (
            <>
              , and SundaeSwap's price is fixed at <span className="tnum">{price(sundae.priceNum, sundae.priceDen, 2)}</span> tUSD per ADA in the deployment, which
              makes the gap the agent traded.
            </>
          ) : (
            "."
          )}{" "}
          The order-book orders each arbitrage took were posted by the team's market simulator from a test wallet the operator funded, so those gains came from the team. The results show
          the script at work, not a market return.
        </p>
      </div>

      <Cockpit live={live} />
    </section>
  );
}

/** Figures from the served decision log, until the transactions are read. */
export function FromRecord() {
  return (
    <span className="from-record" title="The agent's decision log of that run (off-chain/agent-decisions.jsonl). The page swaps in the values read from the transactions once preprod answers.">
      from the run record; the chain read replaces them when it lands.
    </span>
  );
}

/** One run's two trades, each with its gain and its transaction. */
function RunResults({ title, rec, read, onRetry, children }: { title: string; rec: CycleRecord; read: CycleRead; onRetry: () => void; children?: ReactNode }) {
  const g = read.cycle ? gains(read.cycle) : null;
  const wait = <Wait read={read} onRetry={onRetry} />;
  return (
    <div className="res-run">
      <h3 className="res-run-h">
        {title} <Stamp kind="ok">Accepted</Stamp>
      </h3>
      <ul className="results-list">
        <li>
          <span className="res-num gain tnum">
            {g ? <><Count v={signed(g.paired.lovelace)} /> ADA</> : wait}
            {g && g.paired.token !== 0n && <span className="res-also">{signed(g.paired.token)} tUSD</span>}
          </span>
          <span className="res-what">paired orders at SundaeSwap and Minswap V2</span>
          <a className="res-link" href={explorerUrl("tx", rec.merge)} target="_blank" rel="noreferrer" aria-label={`The ${rec.day} paired trade's settling transaction on Cardanoscan`}>
            Cardanoscan <Icon name="external" />
          </a>
        </li>
        <li>
          <span className="res-num gain tnum">{g ? <><Count v={signed(g.arbitrage.lovelace)} /> ADA</> : wait}</span>
          <span className="res-what">order-book arbitrage</span>
          <a className="res-link" href={explorerUrl("tx", rec.arbitrage)} target="_blank" rel="noreferrer" aria-label={`The ${rec.day} arbitrage transaction on Cardanoscan`}>
            Cardanoscan <Icon name="external" />
          </a>
        </li>
      </ul>
      {children && <p className="res-run-note">{children}</p>}
    </div>
  );
}

function Wait({ read, onRetry }: { read: CycleRead; onRetry: () => void }) {
  if (!read.error) return <span className="res-wait">reading</span>;
  return (
    <button type="button" className="res-wait link-btn" onClick={onRetry} title={read.error}>
      not read, retry
    </button>
  );
}

// --- What the agent cannot do --------------------------------------------------------

/** A rule card: a short name, the live limit, a one-line rule, the value now, and the full wording behind an expand. */
type Rule = { id: string; tag: string; fig?: ReactNode; line: ReactNode; say: ReactNode; now?: ReactNode; tests?: string[] };

/** "about 1%" of the vault, from base units. */
const shareOf = (part: bigint, whole: bigint) => {
  if (whole <= 0n) return null;
  const pct = Number((part * 10_000n) / whole) / 100;
  return pct >= 0.95 ? `about ${Math.round(pct)}%` : `about ${pct.toFixed(1)}%`;
};

/** Whole minutes or hours in words; anything else in the compact form. */
export const spoken = (ms: number) =>
  ms % 86_400_000 === 0
    ? `${ms / 86_400_000} day${ms === 86_400_000 ? "" : "s"}`
    : ms % 3_600_000 === 0
      ? `${ms / 3_600_000} hour${ms === 3_600_000 ? "" : "s"}`
      : ms % 60_000 === 0
        ? `${ms / 60_000} minutes`
        : duration(ms);

/** "a day" for a one-day period, else "every 6 hours". */
export const perPeriod = (ms: bigint) => (Number(ms) === 86_400_000 ? "a day" : `every ${spoken(Number(ms))}`);

function CannotDo({ live, onAttempt }: { live: Live; onAttempt: (id: string) => void }) {
  const shown = live.limits;
  const v = live.data?.vault ?? null;
  return (
    <section className="block" id="limits" aria-labelledby="limits-title">
      <div className="block-head rules-head">
        <span className="eyebrow">Guardrails, enforced on chain</span>
        <h2 id="limits-title">What the agent cannot do</h2>
        {shown?.from === "file" ? (
          <p className="from-file" role="status">
            {v ? "The vault's Settings could not be read from preprod just now" : "The vault could not be read from preprod just now"}
            {v?.settingsError ? ` (${v.settingsError})` : live.read.error ? ` (${live.read.error})` : ""}. Shown here are the values the deployment file recorded,{" "}
            <code>deployments/preprod.json</code>; the script enforces the on-chain values either way.{" "}
            <button type="button" className="link-btn" onClick={live.retry}>
              Try again
            </button>
          </p>
        ) : (
          <p>These are the guardrails depositors rely on. Each limit is read live from the vault's on-chain settings, and the vault script checks it on every transaction, whoever sends it.</p>
        )}
        {oneKey(live.deployment?.settings?.authKeyHash, shown?.s.agent, live.deployment?.settings?.applyDelay) && <p className="one-key">{ONE_KEY_NOTE}</p>}
        <p className="block-links">
          <a className="text-link" href="#proof/rules">
            Every rule and its on-chain value
          </a>
        </p>
      </div>
      {shown ? <RuleList s={shown.s} live={live} onAttempt={onAttempt} /> : <p className="quiet-line">Reading the limits.</p>}
    </section>
  );
}

function RuleList({ s, live, onAttempt }: { s: Limits; live: Live; onAttempt: (id: string) => void }) {
  const v = live.data?.vault ?? null;
  const st = v?.state ?? null;
  const nowB = BigInt(live.now);
  const ada = (x: bigint, dp = 0) => `${units(x, dp)} ADA`;
  const pct = `${Number(s.maxPriceDeviationBps) / 100}%`;
  const m = live.pools?.minswap;
  const su = live.pools?.sundae;
  const status = st ? vaultStatus({ paused: s.paused, pending: st.pending, windowEnd: st.window?.windowEnd ?? null, haltedUntil: st.haltedUntil, tradeAfter: st.tradeAfter }, live.now) : null;
  const lossShare = v ? shareOf(s.maxLossPerPeriod, v.lovelace) : null;
  const pending = v?.settings?.pending;
  const applyDelay = live.deployment?.settings?.applyDelay;

  const rules: Rule[] = [
    {
      id: "loss",
      tag: "Loss stop",
      fig: <>{ada(s.maxLossPerPeriod)} <small>{perPeriod(s.periodMs)}</small></>,
      line: <>Once losses pass this{lossShare && <> ({lossShare} of the vault's ADA)</>}, trading stops until the period ends.</>,
      say: (
        <>
          Once its losses pass <V>{ada(s.maxLossPerPeriod)}</V> {perPeriod(s.periodMs)}
          {lossShare && <> ({lossShare} of the vault's ADA)</>}, it may not trade again until the period ends. The trade that crosses the line books its whole loss, so a bad
          day can end above that.
        </>
      ),
      now: st ? (st.haltedUntil > nowB ? <Bad>Halted now: the limit is used up.</Bad> : <>Lost in this period: {units(st.periodEnd > nowB ? st.periodLoss : 0n, 2)} ADA</>) : undefined,
    },
    {
      id: "size",
      tag: "Order size",
      fig: <>{ada(s.maxLegLovelace)} <small>and</small> {units(s.maxLegToken, 0)} <small>tUSD</small></>,
      line: <>The most it can have out in orders at once, in at most {s.maxLegsPerWindow.toString()} orders.</>,
      say: (
        <>
          It can have at most <V>{ada(s.maxLegLovelace)}</V> and <V>{units(s.maxLegToken, 0)} tUSD</V> out in orders at once, in at most {s.maxLegsPerWindow.toString()} orders.
        </>
      ),
      now: v ? (
        <>
          Out in orders now: {units(v.books.reduce((t, b) => t + b.lovelace, 0n), 2)} ADA, {units(v.books.reduce((t, b) => t + b.token, 0n), 2)} tUSD
        </>
      ) : undefined,
    },
    {
      id: "price",
      tag: "Price band",
      fig: <>{pct}</>,
      line: <>Every order is priced this close to the venue's own pool.</>,
      say: (
        <>
          Every order must be priced within <V>{pct}</V> of what that venue's own pool pays for its size.
        </>
      ),
      now:
        m?.ok && su?.ok ? (
          <>
            Pools now: Minswap {price(m.value.price.num, m.value.price.den)}, SundaeSwap {price(su.value.price.num, su.value.price.den)} tUSD per ADA
          </>
        ) : undefined,
    },
    {
      id: "pair",
      tag: "Paired orders",
      fig: <>{ada(s.minProfitLovelace)} <small>or</small> {units(s.minProfitToken, 1)} <small>tUSD</small></>,
      line: <>If both fill, the vault loses nothing and gains at least this.</>,
      say: (
        <>
          Its two orders must be paired so that, if both fill, the vault loses nothing and gains at least <V>{ada(s.minProfitLovelace)}</V> or{" "}
          <V>{units(s.minProfitToken, 1)} tUSD</V>, and everything they bring back must go into the vault. If only one fills, the other expires with the trade and anyone
          may cancel it after that. Its funds come back, the script values the trade at the least favourable pool price, and any loss counts against the daily limit.
        </>
      ),
      tests: ["merge-keep", "close-referencing-one-pool"],
    },
    {
      id: "arb",
      tag: "Arbitrage",
      fig: <>{ada(s.minProfitLovelace)} <small>or</small> {units(s.minProfitToken, 1)} <small>tUSD</small></>,
      line: <>The vault ends with no less of either asset and at least this more.</>,
      say: (
        <>
          An order-book arbitrage must end with no less of either asset and at least <V>{ada(s.minProfitLovelace)}</V> or <V>{units(s.minProfitToken, 1)} tUSD</V> more.
        </>
      ),
      tests: ["f1-poorer", "f1-skim"],
    },
    {
      id: "key",
      tag: "Who may trade",
      fig: <>Agent key</>,
      line: <>Only this key trades, only at approved venues and only in ADA and tUSD.</>,
      say: <>Only the agent's key can trade, only at the approved venues, and only with ADA and tUSD.</>,
      now: v?.settings ? <>{v.settings.current.venues.length} venue scripts approved in Settings</> : undefined,
      tests: ["f1-stranger"],
    },
    {
      id: "time",
      tag: "Time limits",
      fig: <>{spoken(Number(s.maxWindowMs))}</>,
      line: <>Orders expire within this, and then depositors get {spoken(Number(s.withdrawWindowMs))} to leave before the next trade.</>,
      say: (
        <>
          A trade's orders expire within <V>{spoken(Number(s.maxWindowMs))}</V>, and after each trade depositors get <V>{spoken(Number(s.withdrawWindowMs))}</V> in which the
          agent may not start another, so they can always leave first.
        </>
      ),
      now: st ? (Number(st.tradeAfter) > live.now ? <>Exit window: {duration(Number(st.tradeAfter) - live.now)} left</> : st.window ? <>A trade is in progress</> : <>No trade in progress</>) : undefined,
    },
    {
      id: "money",
      tag: "Mid-trade",
      fig: <>On hold</>,
      line: <>Deposits and withdrawals wait while a trade is in progress.</>,
      say: <>Deposits and withdrawals wait while a trade is in progress, so nobody enters or leaves at a price that is about to change.</>,
      now: status ? (
        <>
          {status.deposits ? "Deposits open" : "Deposits closed"}, {status.withdrawals ? "withdrawals open" : "withdrawals closed"}
        </>
      ) : undefined,
      tests: ["open-deposit", "open-withdraw"],
    },
    {
      id: "shares",
      tag: "Deposits and shares",
      fig: <>{ada(s.minDepositLovelace)} <small>min</small></>,
      line: <>Shares outstanding stay at 0 or at least 1.</>,
      say: (
        <>
          Each deposit brings at least <V>{ada(s.minDepositLovelace)}</V>, and the shares outstanding stay at 0 or at least 1, so pushing the share price up far enough to round a later deposit down to nothing would take about a billion ADA in the vault.
        </>
      ),
      now: st ? <>{shareAmt(st.shares)} shares outstanding</> : undefined,
      tests: ["deposit-below-minimum", "withdraw-to-one-share"],
    },
    {
      id: "change",
      tag: "Changing limits",
      fig: applyDelay === undefined ? <>On chain</> : applyDelay === 0 ? <>0 <small>delay</small></> : <>{duration(applyDelay)} <small>delay</small></>,
      line: <>Only by an on-chain proposal{applyDelay === 0 ? ", which can apply at once here" : ""}, and a pause never stops withdrawals.</>,
      say: (
        <>
          {changeRule(live.deployment?.settings?.applyDelay, "these limits")} A pause stops trading and deposits; withdrawals stay open.
        </>
      ),
      now: v ? pending ? <Bad>A proposal is pending</Bad> : <>No proposal pending{s.paused ? "; paused now" : ""}</> : undefined,
    },
  ];

  const attempts = new Map((live.redTeam?.report.attempts ?? []).map((a) => [a.id, a]));

  return (
    <>
      <ol className="rule-grid">
        {rules.map((r) => {
          const tests = (r.tests ?? []).filter((t) => attempts.has(t));
          return (
            <li key={r.id} className="rule-card">
              <span className="rule-tag">
                <RuleIcon id={r.id} />
                {r.tag}
              </span>
              {r.fig && <span className="rule-fig tnum">{r.fig}</span>}
              <p className="rule-line">{r.line}</p>
              {r.now && <p className="rule-now tnum">{r.now}</p>}
              <details className="rule-more">
                <summary>
                  Detail<span className="sr-only">: {r.tag}</span>
                  {tests.length > 0 && (
                    <span className="rule-refused">
                      <b className="tnum">{tests.length}</b> refused on preprod
                    </span>
                  )}
                </summary>
                <div className="rule-pop">
                  <p className="rule-say">{r.say}</p>
                  {tests.length > 0 && (
                    <div className="cannot-test">
                      <span className="refused-mark" aria-hidden="true" />
                      <div>
                        <p className="cannot-test-k">Tried on preprod, refused by the vault script:</p>
                        <ul>
                          {tests.map((t) => (
                            <li key={t}>
                              <button type="button" className="link-btn" onClick={() => onAttempt(t)} aria-haspopup="dialog">
                                {attackTitle(attempts.get(t)!)}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ol>
      <p className="cannot-foot">The red-team run shows that the script refused each attempt but not which rule did, so unit tests in the validator check each rule on its own.</p>
    </>
  );
}

const V = ({ children }: { children: ReactNode }) => <strong className="v tnum">{children}</strong>;
const Bad = ({ children }: { children: ReactNode }) => <span className="bad">{children}</span>;

// --- If you deposit --------------------------------------------------------------------

function IfYouDeposit({ live }: { live: Live }) {
  const l = live.limits?.s ?? null;
  const v = live.data?.vault ?? null;
  const c = live.cycle.cycle;
  const all = c ? { a: c.vault.afterF1.lovelace - c.vault.beforeF2.lovelace, u: c.vault.afterF1.token - c.vault.beforeF2.token } : null;
  const lossShare = l && v ? shareOf(l.maxLossPerPeriod, v.lovelace) : null;
  const per1000 = v ? tokenPer1000Ada(v.token, v.lovelace) : null;
  return (
    <section className="block dep-qa" id="if-you-deposit" aria-labelledby="dep-title">
      <div className="block-head">
        <span className="eyebrow">Risks, fees, exits</span>
        <h2 id="dep-title">If you deposit</h2>
      </div>
      <div className="qa-grid">
        <article>
          <QaIcon d="M12 3l8 3.5v5.5c0 5-3.6 8.2-8 9.5-4.4-1.3-8-4.5-8-9.5V6.5zM8.5 12.5l2.5 2.5 4.5-5" />
          <h3>Is my money safe?</h3>
          <p className="qa-line">A trade cannot pay the agent, because every order it places must pay back into the vault.</p>
          <details className="qa-more">
            <summary>Detail</summary>
          <p>
            A trade cannot pay the agent. Its trades can only be orders at Minswap and SundaeSwap that pay back into the vault
            {l && (
              <>
                : at most <V>{units(l.maxLegLovelace, 0)} ADA</V> and <V>{units(l.maxLegToken, 0)} tUSD</V> out at a time
              </>
            )}
            .
            {l && (
              <>
                {" "}
                If trades lose more than <V>{units(l.maxLossPerPeriod, 0)} ADA</V> {perPeriod(l.periodMs)}
                {lossShare && <> ({lossShare} of the vault's ADA today)</>}, trading stops until the period ends.
              </>
            )}
          </p>
          </details>
          <p className="caveat">
            The limits do not stop bad trades made within them. On this demo one test key is the agent, can change the limits at once and collects the{" "}
            {l ? bpsPct(l.mgmtFeeBps) + " " : ""}fee, so you also rely on that key. No profit is promised.
          </p>
        </article>
        <article>
          <QaIcon d="M4 19h16M6 15l4-4 3 3 5-6" />
          <h3>What has it earned?</h3>
          {all ? (
            <p>
              <V>{signed(all.a)} ADA</V> and <V>{signed(all.u)} tUSD</V> from its two preprod trades on {TRADES_DAY},{" "}
              {c?.from === "chain" ? "read from the transactions" : "from the run record"}. It traded twice more on {LATEST.day}, as the replay at the top shows. With so few trades the page quotes no yearly rate.
            </p>
          ) : (
            <p className="quiet">The two trades' result shows once their transactions are read.</p>
          )}
          <p className="caveat">Both gains come from a market the team set up, so they show the script at work rather than a return.</p>
          <details className="qa-more">
            <summary>Detail</summary>
            <p>
              The team seeded the two pools, and its own market simulator, run from a wallet the operator funded, posted the two orders the arbitrage took.
            </p>
          </details>
          <p className="caveat">
            {l ? <>Management fee {bpsPct(l.mgmtFeeBps)} a year, paid to the operator as new shares. No performance fee. </> : null}tUSD is a preprod test token.
          </p>
        </article>
        <article>
          <QaIcon d="M4 9h13l-3.5-3.5M20 15H7l3.5 3.5" />
          <h3>How do I get paid?</h3>
          <p className="qa-line">Gains stay in the pool and raise the value of your shares. Withdraw whenever no trade is in progress and the script pays out your share.</p>
          <details className="qa-more">
            <summary>Detail</summary>
          <p>
            Deposit {l ? <>at least <V>{units(l.minDepositLovelace, 0)} ADA</V></> : "ADA"} together with tUSD in the vault's current mix
            {per1000 !== null && (
              <>
                {" "}
                (about <span className="tnum">{units(per1000, 2)}</span> tUSD for every 1,000 ADA)
              </>
            )}
            , and receive shares. Withdraw by returning shares, and you get both assets back in proportion.
          </p>
          <p>
            Your wallet needs a little more ADA than you deposit, for the network fee and the ADA that carries your shares, and the tUSD. {TUSD_SOURCE}
          </p>
          <p>
            You can withdraw any time no trade is in progress.
            {l && (
              <>
                {" "}
                A trade's orders expire within {spoken(Number(l.maxWindowMs))}; after each trade you get {spoken(Number(l.withdrawWindowMs))} in which the agent may not start
                another, so you can always leave first.
              </>
            )}
          </p>
          </details>
          <div className="qa-actions">
            <a className="btn btn-primary" href="#deposit">
              Deposit
            </a>
            <a className="btn btn-outline" href="#withdraw">
              Withdraw
            </a>
          </div>
        </article>
        <article>
          <QaIcon d="M9 15a4 4 0 1 1 0-.01M12 12l7-7M16 8l2 2" />
          <h3>What can the operator do?</h3>
          <p className="qa-line">Pause trading and deposits, but never withdrawals.</p>
          <p className="caveat">Depositors rely on the operator not to change the limits against them.</p>
          <details className="qa-more">
            <summary>Detail</summary>
          <p>
            The operator can pause trading and deposits, while withdrawals stay open. {changeRule(live.deployment?.settings?.applyDelay, "the limits")} The limits include which key
            and which venues may trade, so on this deployment depositors rely on the operator not to change them against their interest.
          </p>
          </details>
          {l && <p className="caveat">The {bpsPct(l.mgmtFeeBps)} yearly fee is paid to the operator as new shares, which dilutes every holder by that much a year.</p>}
        </article>
      </div>
    </section>
  );
}

// --- Proof cards and the claim index ------------------------------------------------------

function ProofCards({ live }: { live: Live }) {
  const v = live.data?.vault ?? null;
  const c = live.cycle.cycle;
  const rt = live.redTeam;
  const reading = (failed: boolean) => (failed ? "not read" : "reading");
  const lastAt = live.latest.cycle?.lastDecision;
  const last = lastAt ? when(lastAt).split(", ") : null;
  const cards = [
    {
      href: "#proof/live",
      fig: v ? `${units(v.lovelace, 2)} ADA` : reading(!!live.read.error),
      also: v ? `and ${units(v.token, 2)} tUSD in the vault now` : "in the vault now",
      d: "Read from preprod. Live instruments shows the limits and each pool's price band.",
      count: !!v,
    },
    {
      href: "#proof/txs",
      fig: c ? `${signed(c.vault.afterF1.lovelace - c.vault.beforeF2.lovelace)} ADA` : reading(!!live.cycle.error),
      also: c ? `and ${signed(c.vault.afterF1.token - c.vault.beforeF2.token)} tUSD from the two trades on ${TRADES_DAY}` : `from the two trades on ${TRADES_DAY}`,
      d: "Every transaction lists them, each linked to Cardanoscan.",
      count: !!c,
    },
    {
      href: "#proof/red-team",
      fig: rt ? `${rt.report.attempts.length} of ${rt.report.attempts.length + rt.extras.notRefused.length}` : reading(rt === null),
      also: rt ? `attacks refused, ${rt.extras.notRefused.length === 0 ? "none" : rt.extras.notRefused.length} got through` : "attacks refused",
      d: "The red-team report holds each one with the script path that failed.",
      count: !!rt,
    },
    {
      href: "#proof/log",
      fig: last ? last[0] : reading(!!live.latest.error),
      also: last ? `${last[1]}, the agent's last decision` : "the agent's last decision",
      d: "The agent log gives every decision with its reasons.",
      count: false,
    },
  ];
  return (
    <section className="block" id="proof-cards" aria-labelledby="proof-title">
      <div className="block-head">
        <span className="eyebrow">Evidence</span>
        <h2 id="proof-title">The figures and their proof</h2>
        <p>Four figures from this page, each linked to the record that backs it.</p>
      </div>
      <ul className="tiles proof-figs">
        {cards.map((x) => (
          <li key={x.href}>
            <a className="tile" href={x.href}>
              <span className="tile-fig tnum">
                {x.count ? <Count v={x.fig} /> : x.fig}
                <span className="tile-also">{x.also}</span>
              </span>
              <span className="tile-d">{x.d}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CheckIndex({ live }: { live: Live }) {
  const rt = live.redTeam;
  const items = [
    { href: "#proof/rules", title: "Rules", text: "Every limit in the vault's live on-chain settings, and the pending change, if any." },
    { href: "#proof/live", title: "Live instruments", text: "The limits now, the price band each venue's pool allows, the venues and any orders out." },
    { href: "#proof/log", title: "Agent log", text: `Each decision of the ${LATEST.day} and ${TRADES_DAY} preprod runs, with its reasons, its numbers and its transaction.` },
    {
      href: "#proof/red-team",
      title: "Red-team report",
      text: `${rt ? `${rt.report.attempts.length} live attempts, each with the script path that refused it` : "Live attempts and the script path that refused each"}${live.tests ? `; ${live.tests.count} red-team unit tests in the validator` : ""}.`,
    },
    { href: "#proof/txs", title: "Every transaction", text: "The deployment, the paired trade and the arbitrage, each linked to Cardanoscan." },
  ];
  return (
    <section className="block check" id="check" aria-labelledby="check-title">
      <div className="block-head">
        <span className="eyebrow">Proof page</span>
        <h2 id="check-title">Check every claim</h2>
        <p>The Proof page holds the full record, one tab for each kind of evidence.</p>
      </div>
      <ul className="check-list">
        {items.map((i) => (
          <li key={i.href}>
            <a href={i.href}>
              <span className="check-t">{i.title}</span>
              <span className="check-d">{i.text}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A small line icon for each rule card, in the script's blue. */
const RULE_ICONS: Record<string, string> = {
  loss: "M3 5l5 6 3-3 6 7M13 15h4v-4",
  size: "M4 16V8M9 16V4M14 16v-6",
  price: "M3 7h14M3 13h14M7 4v12",
  pair: "M5 10a3 3 0 1 0 0 .01M15 10a3 3 0 1 0 0 .01M8 10h4",
  arb: "M4 7h11l-3-3M16 13H5l3 3",
  key: "M7 13a3 3 0 1 1 0-.01M9.5 11.5L16 5M13 8l2 2",
  time: "M10 4a6 6 0 1 0 0 12a6 6 0 1 0 0-12M10 7v3l2 2",
  money: "M3 6h14v8H3zM10 10h.01M6 10h.01M14 10h.01",
  shares: "M10 3a7 7 0 1 0 7 7h-7z",
  change: "M5 4v12M15 4v12M3 8h4M13 12h4",
};

function RuleIcon({ id }: { id: string }) {
  const d = RULE_ICONS[id];
  if (!d) return null;
  return (
    <svg className="rule-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** The icon that leads an If-you-deposit tile. */
function QaIcon({ d }: { d: string }) {
  return (
    <svg className="qa-icon" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
