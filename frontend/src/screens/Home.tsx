import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import type { Connected, Live, Section } from "../App";
import type { RedTeamAttempt } from "../lib/logs";
import { bpsPct, count, duration, explorerUrl, price, signed, tokenPer1000Ada, units, vaultStatus, when } from "../ui/format";
import { changeRule, ONE_KEY_NOTE, oneKey, TUSD_SOURCE } from "../ui/copy";
import { Icon } from "../ui/parts";
import { Stamp, type Limits } from "../story/bits";
import { CYCLE, TRADES_DAY } from "../story/record";
import { Attacks, attackTitle, Attempt } from "./Attacks";
import { Cockpit } from "./Cockpit";
import { Position } from "./Position";
import { Replay, type Run } from "./Replay";

type Props = { live: Live; focus: Section | undefined; wallet: Connected | null; onConnect: (c: Connected) => void };

/** Scroll to a home section without changing the route. */
export const goTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

export function Home({ live, focus, wallet, onConnect }: Props) {
  const [run, setRun] = useState<Run>("f2");
  const [attempt, setAttempt] = useState<RedTeamAttempt | null>(null);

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
      <CannotDo live={live} onAttempt={openAttempt} />
      <Replay read={live.cycle} limits={live.limits?.s ?? null} extras={live.extras} run={run} onRun={setRun} onRetry={live.retry} />
      <div className="block" id="break">
        <Attacks redTeam={live.redTeam} tests={live.tests} />
      </div>
      <IfYouDeposit live={live} />
      <Position live={live} wallet={wallet} onConnect={onConnect} />
      <ProofCards live={live} />
      <CheckIndex live={live} />
      <AnimatePresence>{attempt && <Attempt key={attempt.id} a={attempt} tests={live.tests} onClose={() => setAttempt(null)} />}</AnimatePresence>
    </>
  );
}

// --- Hero ---------------------------------------------------------------------------

function Hero({ live }: { live: Live }) {
  const c = live.cycle.cycle;
  const f2 = c ? { a: c.vault.afterF2.lovelace - c.vault.beforeF2.lovelace, u: c.vault.afterF2.token - c.vault.beforeF2.token } : null;
  const f1 = c ? c.vault.afterF1.lovelace - c.vault.afterF2.lovelace : null;
  const all = c ? { a: c.vault.afterF1.lovelace - c.vault.beforeF2.lovelace, u: c.vault.afterF1.token - c.vault.beforeF2.token } : null;
  const rt = live.redTeam;
  const refused = rt ? rt.report.attempts.length : null;
  const tried = rt ? rt.report.attempts.length + rt.extras.notRefused.length : null;
  const sundae = live.extras.sundae;

  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-copy">
        <h1 id="hero-title">A trading agent trades this vault. The Cardano script decides what it may do.</h1>
        <p className="lede">
          Depositors pool ADA and tUSD. The agent trades price gaps between Minswap, SundaeSwap and an order book. Every transaction it sends must pass the vault script's
          limits, and the agent can move money out of the vault only in orders that pay back to it. On this demo one test key trades, can change the limits at once and is paid the fee.{" "}
          <strong className="lede-note">The agent is rule-based, built to take an AI model, and is not running now.</strong>
        </p>

        <div className="results" aria-labelledby="results-title">
          <h2 id="results-title" className="results-h">
            What it has done on preprod, {TRADES_DAY}
          </h2>
          <ul className="results-list">
            <li>
              <span className="res-num gain tnum">
                <Stamp kind="ok">Accepted</Stamp>
                {f2 ? <>{signed(f2.a)} ADA</> : <Wait live={live} />}
                {f2 && f2.u !== 0n && <span className="res-also">{signed(f2.u)} tUSD</span>}
              </span>
              <span className="res-what">paired orders at SundaeSwap and Minswap V2, one trade</span>
              <a className="res-link" href={explorerUrl("tx", CYCLE.merge)} target="_blank" rel="noreferrer" aria-label="The paired trade's settling transaction on Cardanoscan">
                Cardanoscan <Icon name="external" />
              </a>
            </li>
            <li>
              <span className="res-num gain tnum">
                <Stamp kind="ok">Accepted</Stamp>
                {f1 !== null ? <>{signed(f1)} ADA</> : <Wait live={live} />}
              </span>
              <span className="res-what">order-book arbitrage, in one transaction</span>
              <a className="res-link" href={explorerUrl("tx", CYCLE.arbitrage)} target="_blank" rel="noreferrer" aria-label="The arbitrage transaction on Cardanoscan">
                Cardanoscan <Icon name="external" />
              </a>
            </li>
            <li>
              <span className="res-num script tnum">
                <Stamp kind="no">Refused</Stamp>
                {refused !== null && tried !== null ? `${refused} of ${tried}` : rt === null ? "no report" : "…"}
              </span>
              <span className="res-what">attacks on the live vault, refused by its script</span>
              <a className="res-link" href="#break" onClick={(e) => (e.preventDefault(), goTo("break"))}>
                Try to break it
              </a>
            </li>
          </ul>
          {all && c && (
            <p className="results-note">
              Together the two trades added <strong className="gain tnum">{signed(all.a)} ADA</strong> and <strong className="gain tnum">{signed(all.u)} tUSD</strong> to the
              vault, {c.from === "chain" ? "read from the transactions on chain." : <FromRecord />}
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
          On preprod the team seeded both pools and the tUSD token
          {sundae ? (
            <>
              , and SundaeSwap's price is fixed at <span className="tnum">{price(sundae.priceNum, sundae.priceDen, 2)}</span> tUSD per ADA in the deployment. That fixed
              price makes the gap the agent traded.
            </>
          ) : (
            "."
          )}{" "}
          The two order-book orders the arbitrage took were posted by the team's own market simulator, from a test wallet the operator funded, so its gain came from the
          team. Both results show the script at work, not a return.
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

function Wait({ live }: { live: Live }) {
  if (!live.cycle.error) return <span className="res-wait">reading</span>;
  return (
    <button type="button" className="res-wait link-btn" onClick={live.retry} title={live.cycle.error}>
      not read, retry
    </button>
  );
}

// --- What the agent cannot do --------------------------------------------------------

type Rule = { id: string; say: ReactNode; now?: ReactNode; tests?: string[] };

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
      <div className="block-head">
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
          <p>Each limit is read live from the vault's on-chain settings and checked by the vault script on every transaction, whoever sends it.</p>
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

  const rules: Rule[] = [
    {
      id: "loss",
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
      say: (
        <>
          Its two orders must be paired so that, if both fill, the vault loses nothing and gains at least <V>{ada(s.minProfitLovelace)}</V> or{" "}
          <V>{units(s.minProfitToken, 1)} tUSD</V>; everything they bring back must go into the vault. If only one fills, the other expires
          with the trade and anyone may cancel it after that; its funds come back, the script values the trade at the least favourable pool price, and any loss counts against
          the daily limit.
        </>
      ),
      tests: ["merge-keep", "close-referencing-one-pool"],
    },
    {
      id: "arb",
      say: (
        <>
          An order-book arbitrage must end with no less of either asset and at least <V>{ada(s.minProfitLovelace)}</V> or <V>{units(s.minProfitToken, 1)} tUSD</V> more.
        </>
      ),
      tests: ["f1-poorer", "f1-skim"],
    },
    {
      id: "key",
      say: <>Only the agent's key can trade, only at the approved venues, and only with ADA and tUSD.</>,
      now: v?.settings ? <>{v.settings.current.venues.length} venue scripts approved in Settings</> : undefined,
      tests: ["f1-stranger"],
    },
    {
      id: "time",
      say: (
        <>
          A trade's orders expire within <V>{spoken(Number(s.maxWindowMs))}</V>. After each trade, depositors get <V>{spoken(Number(s.withdrawWindowMs))}</V> in which the agent
          may not start another, so they can always leave first.
        </>
      ),
      now: st ? (Number(st.tradeAfter) > live.now ? <>Exit window: {duration(Number(st.tradeAfter) - live.now)} left</> : st.window ? <>A trade is in progress</> : <>No trade in progress</>) : undefined,
    },
    {
      id: "money",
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
      say: (
        <>
          Each deposit brings at least <V>{ada(s.minDepositLovelace)}</V>, and the shares outstanding stay at 0 or at least 1,000,000, so making one share worth 1,000 ADA would take about a billion ADA in the vault.
        </>
      ),
      now: st ? <>{count(st.shares)} shares outstanding</> : undefined,
      tests: ["deposit-below-minimum", "withdraw-to-one-share"],
    },
    {
      id: "change",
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
      <ol className="cannot">
        {rules.map((r) => {
          const tests = (r.tests ?? []).filter((t) => attempts.has(t));
          return (
            <li key={r.id} className="cannot-item">
              <p className="cannot-say">{r.say}</p>
              {r.now && <p className="cannot-now tnum">{r.now}</p>}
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
            </li>
          );
        })}
      </ol>
      <p className="cannot-foot">The red-team run shows that the script refused each attempt, not which of its rules did. Unit tests in the validator check each rule alone.</p>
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
        <h2 id="dep-title">If you deposit</h2>
      </div>
      <div className="qa-grid">
        <article>
          <h3>Is my money safe?</h3>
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
          <p className="caveat">
            Not covered: the agent can still trade badly within these limits. The limits bound what the agent's trades can do. On this demo the same test key trades, can
            change the limits at once (see What can the operator do?) and is paid the {l ? bpsPct(l.mgmtFeeBps) + " " : ""}fee, so today you also rely on that key. The
            limits do not promise profit.
          </p>
        </article>
        <article>
          <h3>What has it earned?</h3>
          {all ? (
            <p>
              <V>{signed(all.a)} ADA</V> and <V>{signed(all.u)} tUSD</V> from its two preprod trades on {TRADES_DAY},{" "}
              {c?.from === "chain" ? "read from the transactions" : "from the run record"}. That is all the trading so far, so this page quotes no yearly rate.
            </p>
          ) : (
            <p className="quiet">The two trades' result shows once their transactions are read.</p>
          )}
          <p>
            Both gains come from a market the team set up: the team seeded the two pools, and its own market simulator, run from a wallet the operator funded, posted the two
            orders the arbitrage took. They show the script at work, not a return.
          </p>
          <p className="caveat">
            {l ? <>Management fee {bpsPct(l.mgmtFeeBps)} a year, paid to the operator as new shares. No performance fee. </> : null}tUSD is a preprod test token.
          </p>
        </article>
        <article>
          <h3>How do I get in and out?</h3>
          <p>
            Deposit {l ? <>at least <V>{units(l.minDepositLovelace, 0)} ADA</V></> : "ADA"} together with tUSD in the vault's current mix
            {per1000 !== null && (
              <>
                {" "}
                (about <span className="tnum">{units(per1000, 2)}</span> tUSD for every 1,000 ADA)
              </>
            )}
            , and receive shares. Withdraw by returning shares; you get both assets back in proportion.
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
          <h3>What can the operator do?</h3>
          <p>
            Pause trading and deposits; withdrawals stay open during a pause. {changeRule(live.deployment?.settings?.applyDelay, "the limits")} The limits include which key
            and which venues may trade, so on this deployment depositors rely on the operator not to change them against their interest.
          </p>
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
  const last = c?.lastDecision ? when(c.lastDecision).split(", ") : null;
  const cards = [
    {
      href: "#proof/live",
      fig: v ? `${units(v.lovelace, 2)} ADA` : reading(!!live.read.error),
      also: v ? `and ${units(v.token, 2)} tUSD in the vault now` : "in the vault now",
      d: "Read from preprod. Live instruments shows the limits and each pool's price band.",
    },
    {
      href: "#proof/txs",
      fig: c ? `${signed(c.vault.afterF1.lovelace - c.vault.beforeF2.lovelace)} ADA` : reading(!!live.cycle.error),
      also: c ? `and ${signed(c.vault.afterF1.token - c.vault.beforeF2.token)} tUSD from the two trades` : "from the two trades",
      d: "Every transaction lists them, each linked to Cardanoscan.",
    },
    {
      href: "#proof/red-team",
      fig: rt ? `${rt.report.attempts.length} of ${rt.report.attempts.length + rt.extras.notRefused.length}` : reading(rt === null),
      also: rt ? `attacks refused, ${rt.extras.notRefused.length === 0 ? "none" : rt.extras.notRefused.length} got through` : "attacks refused",
      d: "The red-team report holds each one with the script path that failed.",
    },
    {
      href: "#proof/log",
      fig: last ? last[0] : reading(!!live.cycle.error),
      also: last ? `${last[1]}, the agent's last decision` : "the agent's last decision",
      d: "The agent log gives every decision with its reasons.",
    },
  ];
  return (
    <section className="block" id="proof-cards" aria-labelledby="proof-title">
      <div className="block-head">
        <h2 id="proof-title">Show the proof</h2>
        <p>Four figures from this page, each with the record that backs it.</p>
      </div>
      <ul className="tiles proof-figs">
        {cards.map((x) => (
          <li key={x.href}>
            <a className="tile" href={x.href}>
              <span className="tile-fig tnum">
                {x.fig}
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
    { href: "#proof/log", title: "Agent log", text: "Each decision of the final preprod run, with its reasons, its numbers and its transaction." },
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
        <h2 id="check-title">Check every claim</h2>
        <p>The full Proof page, one line per tab.</p>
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
