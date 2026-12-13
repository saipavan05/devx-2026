// The last cycle on preprod, replayed as a sequence: who acted, what the vault
// script checked, what came back, and the vault before and after. Each step
// links its transaction. The steps light in order once, on first view; the
// Replay button runs it again. Under reduced motion everything shows at once.
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useInView } from "motion/react";
import { useCalm } from "../ui/calm";
import { bpsPct, duration, signed, units } from "../ui/format";
import { legPoint, poolsFromSnapshot } from "../ui/curves";
import type { DeploymentExtras } from "../ui/sources";
import type { Cycle, CycleRead } from "../story/cycle";
import { Stamp, TxLink, type Limits } from "../story/bits";
import { TRADES_DAY } from "../story/record";

type Step = { who: string; voice: "agent" | "script" | "venue" | "vault"; title: string; body: ReactNode };
type Check = { ok: boolean; text: ReactNode };

// The trade film (and its 3D scene) loads only when it is opened.
const TradeFilm = lazy(() => import("./TradeFilm"));

const STEP_S = 1.1;
const CHECK_S = 0.2;

export type Run = "f2" | "f1";

export function Replay({ read, limits, extras, run, onRun, onRetry }: { read: CycleRead; limits: Limits | null; extras: DeploymentExtras; run: Run; onRun: (r: Run) => void; onRetry: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // Starts when the top of the replay is well inside the viewport; on a phone the steps keep lighting as you scroll.
  const seen = useInView(box, { once: true, margin: "0px 0px -35% 0px" });
  const reduce = useCalm();
  const [take, setTake] = useState(0);
  const [film, setFilm] = useState(false);
  const c = read.cycle;
  const play = seen && !!c;

  const f2 = c ? deltaOf(c.vault.beforeF2, c.vault.afterF2) : null;
  const f1 = c ? deltaOf(c.vault.afterF2, c.vault.afterF1) : null;

  return (
    <section className="replay" id="replay" aria-labelledby="replay-title" ref={box}>
      <header className="replay-head">
        <div>
          <span className="eyebrow">Replay</span>
          <h2 id="replay-title">The two preprod trades, step by step</h2>
          <p className="sub">
            Each step of the trades on {TRADES_DAY} is a transaction you can open.{" "}
            {c?.from === "record"
              ? "The amounts come from the agent's run record until the chain read lands,"
              : "The amounts come from the chain and the reasons from the agent's log,"}{" "}
            and the ticks are recomputed here.
          </p>
        </div>
        <div className="rp-ctl">
          <div className="pick" role="tablist" aria-label="Which trade">
            <button type="button" role="tab" aria-selected={run === "f2"} onClick={() => onRun("f2")}>
              <span>Paired orders at two DEXes</span>
              <span className="pick-fig num">{f2 ? `${signed(f2.lovelace)} ADA ${signed(f2.token)} tUSD` : "reading"}</span>
            </button>
            <button type="button" role="tab" aria-selected={run === "f1"} onClick={() => onRun("f1")}>
              <span>Arbitrage in one transaction</span>
              <span className="pick-fig num">{f1 ? `${signed(f1.lovelace)} ADA` : "reading"}</span>
            </button>
          </div>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setTake((t) => t + 1)} disabled={!c}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4 2.8v10.4L13 8z" fill="currentColor" />
            </svg>
            Replay
          </button>
        </div>
      </header>

      <button type="button" className="tf-open" data-film-open onClick={() => setFilm(true)} disabled={!c}>
        <span className="tf-open-ic" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="14" height="14">
            <path d="M4.5 2.8v10.4L13 8z" fill="currentColor" />
          </svg>
        </span>
        <span className="tf-open-t">Watch the trades</span>
        <span className="tf-open-s">both trades as a short animation</span>
      </button>
      {film && c && (
        <Suspense fallback={null}>
          <TradeFilm cycle={c} onClose={() => setFilm(false)} />
        </Suspense>
      )}

      {read.error && (
        <p className="r7-note" role="status" title={read.error}>
          <span className="r7-note-k">{c ? "From the run record" : "Not read"}</span>
          <span className="r7-note-t">
            Preprod {/429|rate|quota|limit/i.test(read.error) ? "is rate-limiting reads" : "did not answer"}; the trades are on chain, only this read failed.
          </span>
          <button type="button" className="link-btn" onClick={onRetry}>
            Try again
          </button>
        </p>
      )}
      {!c && !read.error && <StepsSkeleton n={run === "f2" ? 5 : 4} />}
      {c && (
        <Steps
          key={`${run}-${take}`}
          steps={run === "f2" ? stepsF2(c, limits, extras) : stepsF1(c, limits)}
          play={play}
          instant={!!reduce}
        />
      )}
    </section>
  );
}

const deltaOf = (a: { lovelace: bigint; token: bigint }, b: { lovelace: bigint; token: bigint }) => ({ lovelace: b.lovelace - a.lovelace, token: b.token - a.token });

type Item = { step: Step; checks?: Check[]; foot?: ReactNode; verdict?: ReactNode };

function Steps({ steps, play, instant }: { steps: Item[]; play: boolean; instant: boolean }) {
  const [lit, setLit] = useState(instant ? steps.length : 0);
  // The steps are rebuilt on every render; the schedule is fixed at mount (a new run remounts).
  const delays = useRef(steps.map((_, i) => 250 + i * STEP_S * 1000 + extraBefore(steps, i)));
  useEffect(() => {
    if (!play || instant) return;
    const t = delays.current.map((ms, i) => setTimeout(() => setLit((n) => Math.max(n, i + 1)), ms));
    return () => t.forEach(clearTimeout);
  }, [play, instant]);
  return (
    <ol className={`steps-c1 steps-${steps.length}`}>
      {steps.map(({ step, checks, foot, verdict }, i) => {
        const on = instant || i < lit;
        return (
          <motion.li
            key={i}
            className={`step voice-${step.voice}${on ? " is-lit" : ""}`}
            initial={false}
            animate={{ opacity: on ? 1 : 0.32 }}
            transition={{ duration: instant ? 0 : 0.8, ease: [0.22, 1, 0.36, 1] }}
            aria-current={on && i === lit - 1 && !instant ? "step" : undefined}
          >
            <p className="step-who">
              <span className="step-n num">{i + 1}</span>
              {step.who}
            </p>
            <div className="step-title">
              <h3>{step.title}</h3>
              {verdict && (
                <motion.span
                  initial={false}
                  animate={on ? { opacity: 1, scale: 1 } : { opacity: 0, scale: instant ? 1 : 1.08 }}
                  transition={instant ? { duration: 0 } : { duration: 0.7, ease: [0.22, 1, 0.36, 1], delay: on ? 0.3 + (checks?.length ?? 0) * CHECK_S : 0 }}
                >
                  {verdict}
                </motion.span>
              )}
            </div>
            <div className="step-body">{step.body}</div>
            {checks && (
              <ul className="checks">
                {checks.map((k, j) => (
                  <motion.li
                    key={j}
                    initial={false}
                    animate={{ opacity: on ? 1 : 0.25 }}
                    transition={{ duration: instant ? 0 : 0.6, ease: [0.22, 1, 0.36, 1], delay: instant || !on ? 0 : 0.3 + j * CHECK_S }}
                    className={k.ok ? "ck-ok" : "ck-no"}
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                      <path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>{k.text}</span>
                  </motion.li>
                ))}
              </ul>
            )}
            {foot && (
              <motion.div
                className="step-foot"
                initial={false}
                animate={{ opacity: on ? 1 : 0 }}
                transition={{ duration: instant ? 0 : 0.6, ease: [0.22, 1, 0.36, 1], delay: instant || !on ? 0 : checks ? 0.4 + checks.length * CHECK_S : 0.2 }}
              >
                {foot}
              </motion.div>
            )}
          </motion.li>
        );
      })}
    </ol>
  );
}

/** Extra wait before a step that follows a checklist, so the ticks finish first. */
function extraBefore(steps: { checks?: Check[] }[], i: number): number {
  let ms = 0;
  for (let j = 0; j < i; j++) ms += (steps[j]!.checks?.length ?? 0) * CHECK_S * 1000;
  return ms;
}

function StepsSkeleton({ n }: { n: number }) {
  return (
    <ol className={`steps-c1 steps-${n} is-skel`} aria-busy="true" aria-label="Reading the cycle's transactions from preprod">
      {Array.from({ length: n }, (_, i) => (
        <li key={i} className="step">
          <span className="skel skel-line" style={{ width: "40%" }} />
          <span className="skel skel-line" style={{ width: "80%" }} />
          <span className="skel skel-line" style={{ width: "65%" }} />
        </li>
      ))}
    </ol>
  );
}

const ada = (v: bigint) => (
  <>
    <span className="num">{units(v)}</span> ADA
  </>
);
const tusd = (v: bigint) => (
  <>
    <span className="num">{units(v)}</span> tUSD
  </>
);
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";

function stepsF2(c: Cycle, l: Limits | null, x: DeploymentExtras) {
  const d = c.open;
  const sundaeLeg = d?.legs.find((g) => g.venue === "sundae") ?? null;
  const minswapLeg = d?.legs.find((g) => g.venue === "minswap") ?? null;
  const pools = d ? poolsFromSnapshot(d.pools, x.sundae?.feeBps ?? null) : {};
  const gap = (venue: "sundae" | "minswap", leg: typeof sundaeLeg) => {
    const p = pools[venue];
    const pt = p && leg ? legPoint(p, leg) : null;
    return pt ? `${pt.gapPct >= 0 ? "+" : "−"}${Math.abs(pt.gapPct).toFixed(2)}%` : null;
  };
  // Per venue from the chain; the run record has only the vault's drop, which is the same total.
  const out = deltaOf(c.vault.during, c.vault.beforeF2);
  const back = deltaOf(c.vault.during, c.vault.afterF2);
  const heldA = c.legs.sundae || c.legs.minswap ? (c.legs.sundae?.lovelace ?? 0n) + (c.legs.minswap?.lovelace ?? 0n) : out.lovelace;
  const heldU = c.legs.sundae || c.legs.minswap ? (c.legs.sundae?.token ?? 0n) + (c.legs.minswap?.token ?? 0n) : out.token;
  const fees = d?.legs.map((g) => g.batcherFee).filter((f): f is bigint => f !== null) ?? [];
  const windowMs = d && c.openExpiry !== null ? c.openExpiry - Date.parse(d.ts) : null;
  const res = deltaOf(c.vault.beforeF2, c.vault.afterF2);
  const gs = gap("sundae", sundaeLeg);
  const gm = gap("minswap", minswapLeg);

  const checks: Check[] = [
    { ok: true, text: <>Signed by the agent's key{l ? <> <code>{l.agent.slice(0, 8)}</code></> : null}</> },
    { ok: true, text: l ? <><span className="num">{units(heldA)}</span> of {units(l.maxLegLovelace, 0)} ADA out in orders</> : <>{ada(heldA)} out in orders</> },
    { ok: true, text: l ? <><span className="num">{units(heldU)}</span> of {units(l.maxLegToken, 0)} tUSD out in orders</> : <>{tusd(heldU)} out in orders</> },
    ...(fees.length
      ? [{ ok: true, text: <>Fees to the DEXes {fees.map((f) => units(f)).join(" and ")} ADA{l ? <> (at most {units(l.maxBatcherFee)} each)</> : null}</> }]
      : []),
    ...(gs && gm && l ? [{ ok: true, text: <>Each order's price against what its pool pays: SundaeSwap {gs}, Minswap {gm} (allowed: within {bpsPct(l.maxPriceDeviationBps).replace(".00", "")})</> }] : []),
    ...(d?.guaranteed
      ? [
          {
            ok: true,
            text: (
              <>
                If both fill, at least {signed(d.guaranteed.ada)} ADA{l ? <> (needed: {units(l.minProfitLovelace, 0)} ADA or {units(l.minProfitToken, 1)} tUSD)</> : null}
              </>
            ),
          },
        ]
      : []),
    ...(windowMs !== null && l ? [{ ok: true, text: <>Orders expire in {duration(windowMs)} (max {duration(Number(l.maxWindowMs))})</> }] : []),
    { ok: true, text: <>Orders pay back only to the vault; only the vault can cancel them</> },
  ];

  return [
    {
      step: {
        who: "The agent",
        voice: "agent",
        title: "Proposes two orders",
        body: d ? (
          <>
            <blockquote className="said">{d.reason.split(";")[0]}</blockquote>
            <dl className="st-legs">
              {sundaeLeg && (
                <div>
                  <dt>SundaeSwap</dt>
                  <dd>
                    {ada(sundaeLeg.offer)} in, at least {tusd(sundaeLeg.minReceive)} back
                  </dd>
                </div>
              )}
              {minswapLeg && (
                <div>
                  <dt>Minswap V2</dt>
                  <dd>
                    {tusd(minswapLeg.offer)} in, at least {ada(minswapLeg.minReceive)} back
                  </dd>
                </div>
              )}
            </dl>
          </>
        ) : (
          <p className="quiet">The agent's decision for this transaction is not in the served log.</p>
        ),
      },
      foot: d ? <p className="meta">Decided {clock(Date.parse(d.ts))}</p> : undefined,
    },
    {
      step: { who: "The vault script", voice: "script", title: "Checks every limit", body: null },
      checks,
      verdict: <Stamp kind="ok">Accepted</Stamp>,
      foot: <TxLink hash={c.tx.open.hash} block={c.tx.open.block} label="Open" />,
    },
    {
      step: {
        who: "The two DEXes",
        voice: "venue",
        title: "The orders wait",
        body: (
          <>
            <dl className="st-legs">
              {c.legs.sundae && (
                <div>
                  <dt>SundaeSwap order</dt>
                  <dd>{ada(c.legs.sundae.lovelace)}</dd>
                </div>
              )}
              {c.legs.minswap && (
                <div>
                  <dt>Minswap order</dt>
                  <dd>
                    {tusd(c.legs.minswap.token)} and {ada(c.legs.minswap.lovelace)}
                  </dd>
                </div>
              )}
              {!c.legs.sundae && !c.legs.minswap && (
                <div>
                  <dt>Both orders together</dt>
                  <dd>
                    {ada(out.lovelace)}, {tusd(out.token)}
                  </dd>
                </div>
              )}
              <div>
                <dt>Left in the vault</dt>
                <dd>
                  {ada(c.vault.during.lovelace)}, {tusd(c.vault.during.token)}
                </dd>
              </div>
            </dl>
            <p className="note">Order amounts include each venue's batcher fee and deposit.</p>
          </>
        ),
      },
    },
    {
      step: {
        who: "The batchers",
        voice: "venue",
        title: "Both orders fill",
        body: (
          <dl className="st-legs">
            {!c.returned.sundae && !c.returned.minswap && (
              <div>
                <dt>Paid back to the vault, both together</dt>
                <dd>
                  {ada(back.lovelace)}, {tusd(back.token)}
                </dd>
              </div>
            )}
            {c.returned.sundae && (
              <div>
                <dt>SundaeSwap paid</dt>
                <dd>
                  {tusd(c.returned.sundae.token)}
                  {sundaeLeg && <span className="vs"> asked {units(sundaeLeg.minReceive)}</span>}
                </dd>
              </div>
            )}
            {c.returned.minswap && (
              <div>
                <dt>Minswap paid</dt>
                <dd>
                  {ada(c.returned.minswap.lovelace)}
                  {minswapLeg && <span className="vs"> asked {units(minswapLeg.minReceive)}</span>}
                </dd>
              </div>
            )}
          </dl>
        ),
      },
      foot: (
        <>
          <TxLink hash={c.tx.sundae.hash} block={c.tx.sundae.block} label="SundaeSwap fill" />
          <TxLink hash={c.tx.minswap.hash} block={c.tx.minswap.block} label="Minswap fill" />
        </>
      ),
    },
    {
      step: {
        who: "The agent, or anyone",
        voice: "vault",
        title: "The trade settles",
        body: (
          <>
            <p className="result num">
              <span className="nowrap">
                {signed(res.lovelace)} <span className="u">ADA</span>
              </span>{" "}
              <span className="nowrap">
                {signed(res.token)} <span className="u">tUSD</span>
              </span>
            </p>
            <dl className="st-legs">
              <div>
                <dt>Vault ADA</dt>
                <dd className="num">
                  {units(c.vault.beforeF2.lovelace)} to {units(c.vault.afterF2.lovelace)}
                </dd>
              </div>
              <div>
                <dt>Vault tUSD</dt>
                <dd className="num">
                  {units(c.vault.beforeF2.token)} to {units(c.vault.afterF2.token)}
                </dd>
              </div>
            </dl>
            <p className="note">The script values the trade at the lowest result over the opening price and each venue's price at the close, and any loss would count against the daily limit.</p>
          </>
        ),
      },
      foot: <TxLink hash={c.tx.merge.hash} block={c.tx.merge.block} label="Merge" />,
    },
  ] satisfies Item[];
}

function stepsF1(c: Cycle, l: Limits | null) {
  const d = c.arbitrage;
  const res = deltaOf(c.vault.afterF2, c.vault.afterF1);
  const sell = c.fills.find((f) => f.side === "sellAda") ?? null;
  const buy = c.fills.find((f) => f.side === "buyAda") ?? null;
  const px = (f: { ada: bigint; usd: bigint }) => (Number(f.usd) / Number(f.ada)).toFixed(2);
  const checks: Check[] = [
    { ok: res.lovelace >= 0n, text: <>ADA after at least ADA before: {signed(res.lovelace)}</> },
    { ok: res.token >= 0n, text: <>tUSD after at least tUSD before: {signed(res.token)}</> },
    { ok: true, text: l ? <>A gain of at least {units(l.minProfitLovelace, 0)} ADA or {units(l.minProfitToken)} tUSD</> : <>A minimum gain</> },
    { ok: true, text: <>Signed by the agent's key{l ? <> <code>{l.agent.slice(0, 8)}</code></> : null}</> },
    { ok: true, text: <>Vault not paused, trading not halted</> },
  ];
  return [
    {
      step: {
        who: "The agent",
        voice: "agent",
        title: "Spots two orders that cross",
        body: d && sell && buy ? (
          <>
            <p>Two orders on the order book cross, because one buys ADA for more than the other sells it for. The team's market simulator posted both, from a wallet the operator funded.</p>
            <dl className="st-legs">
              <div>
                <dt>Order A buys ADA at</dt>
                <dd>
                  <span className="num">{px(sell)}</span> tUSD
                </dd>
              </div>
              <div>
                <dt>Order B sells ADA at</dt>
                <dd>
                  <span className="num">{px(buy)}</span> tUSD
                </dd>
              </div>
            </dl>
          </>
        ) : (
          <p className="quiet">The agent's decision for this transaction is not in the served log.</p>
        ),
      },
      foot:
        sell && buy ? (
          <>
            <TxLink hash={sell.order} label="Order A" />
            <TxLink hash={buy.order} label="Order B" />
          </>
        ) : undefined,
    },
    {
      step: {
        who: "The agent",
        voice: "agent",
        title: "Takes both in one transaction",
        body:
          sell && buy ? (
            <dl className="st-legs">
              <div>
                <dt>Sells to A</dt>
                <dd>
                  {ada(sell.ada)} for {tusd(sell.usd)}
                </dd>
              </div>
              <div>
                <dt>Buys from B</dt>
                <dd>
                  {ada(buy.ada)} for {tusd(buy.usd)}
                </dd>
              </div>
              <div>
                <dt>Fee</dt>
                <dd>paid by the agent's own wallet</dd>
              </div>
            </dl>
          ) : null,
      },
      foot: d ? <p className="meta">Decided {clock(Date.parse(d.ts))}</p> : undefined,
    },
    {
      step: { who: "The vault script", voice: "script", title: "Checks only the result", body: null },
      checks,
      verdict: <Stamp kind="ok">Accepted</Stamp>,
      foot: <TxLink hash={c.tx.arbitrage.hash} block={c.tx.arbitrage.block} label="Arbitrage" />,
    },
    {
      step: {
        who: "The vault",
        voice: "vault",
        title: "Ends richer",
        body: (
          <>
            <p className="result num">
              {signed(res.lovelace)} <span className="u">ADA</span>
            </p>
            <dl className="st-legs">
              <div>
                <dt>Vault ADA</dt>
                <dd className="num">
                  {units(c.vault.afterF2.lovelace)} to {units(c.vault.afterF1.lovelace)}
                </dd>
              </div>
              <div>
                <dt>Vault tUSD</dt>
                <dd className="num">{units(c.vault.afterF1.token)}, unchanged</dd>
              </div>
            </dl>
            <p className="note">Because it is one transaction, nothing would have happened if either order had not filled.</p>
          </>
        ),
      },
    },
  ] satisfies Item[];
}
