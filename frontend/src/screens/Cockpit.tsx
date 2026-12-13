import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { Live } from "../App";
import { duration, price, signed, units, vaultStatus, when, type Status } from "../ui/format";
import { Ticker } from "../ui/live";
import type { Cycle, Value } from "../story/cycle";
import { TRADES_DAY } from "../story/record";
import { TxLink } from "../story/bits";
import { agentIdle } from "../ui/copy";

// One picture of the vault: the script drawn as a line around the pool, the
// agent inside it, the venues and depositors outside, and a gate on the line
// wherever value may cross. Live, it shows the State datum as last read; in
// replay it steps through the final preprod run's trades, read from their
// transactions. The agent moves only in the replay: the page cannot see
// whether the agent is running now.

const W = 720;
const H = 600;
const C = { x: 360, y: 300 };
const R = 160;
const ORBIT = 104;

type Gate = "open" | "closed" | "halt";
type Gates = { you: Gate; venues: Gate; book: Gate };
type Pill = { id: string; venue: "minswap" | "sundae" | "book"; where: "out" | "back"; text: string; tone: "agent" | "gain" };

const pct = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
const at = (x: number, y: number): CSSProperties => ({ left: pct(x, W), top: pct(y, H) });

const NODE = {
  you: { x: C.x, y: 42 },
  minswap: { x: 86, y: C.y },
  sundae: { x: W - 86, y: C.y },
  book: { x: C.x, y: H - 42 },
};
const GATE = {
  you: { x: C.x, y: C.y - R, rot: 0 },
  minswap: { x: C.x - R, y: C.y, rot: 90 },
  sundae: { x: C.x + R, y: C.y, rot: 90 },
  book: { x: C.x, y: C.y + R, rot: 0 },
};
const PILL: Record<Pill["venue"], Record<Pill["where"], { x: number; y: number }>> = {
  minswap: { out: { x: 86, y: C.y + 58 }, back: { x: C.x - 92, y: C.y + 40 } },
  sundae: { out: { x: W - 86, y: C.y + 58 }, back: { x: C.x + 92, y: C.y + 40 } },
  book: { out: { x: C.x + 118, y: H - 42 }, back: { x: C.x, y: C.y + 104 } },
};

/** Where a spoke starts (just outside the core) and ends (at the node's edge). */
function spoke(k: keyof typeof NODE) {
  const n = NODE[k];
  const dx = n.x - C.x;
  const dy = n.y - C.y;
  const len = Math.hypot(dx, dy);
  const end = k === "you" || k === "book" ? 26 : 76;
  return { x0: C.x + (dx / len) * 72, y0: C.y + (dy / len) * 72, x1: n.x - (dx / len) * end, y1: n.y - (dy / len) * end };
}

/** Value moving along a spoke: out from the vault to a venue, or back in. */
type Flow = { k: keyof typeof NODE; dir: "out" | "in" };

type Tx = { label: string; hash: string; block?: number };
type Step = { title: string; text: string; txs: Tx[]; core: Value; gates: Gates; pills: Pill[]; lit: ("minswap" | "sundae" | "book" | "you")[]; flows: Flow[] };

const adaTok = (o: Value) =>
  o.token > 0n && o.lovelace > 3_000_000n ? `${units(o.lovelace, 2)} ADA + ${units(o.token, 2)} tUSD` : o.token > 0n ? `${units(o.token, 2)} tUSD` : `${units(o.lovelace, 2)} ADA`;
const sig = (v: bigint, unit: string) => `${signed(v)} ${unit}`;

function replaySteps(c: Cycle): Step[] {
  const f2 = { lovelace: c.vault.afterF2.lovelace - c.vault.beforeF2.lovelace, token: c.vault.afterF2.token - c.vault.beforeF2.token };
  const f1 = c.vault.afterF1.lovelace - c.vault.afterF2.lovelace;
  const tx = (label: string, t: { hash: string; block?: number }): Tx => ({ label, hash: t.hash, block: t.block });
  const pill = (venue: "minswap" | "sundae", o: Value | null, where: Pill["where"], tone: Pill["tone"]): Pill[] =>
    o ? [{ id: `${venue}-${where}`, venue, where, text: where === "out" ? `Order: ${adaTok(o)}` : `Back: ${adaTok(o)}`, tone }] : [];
  return [
    {
      title: "No trade in progress",
      text: "The vault holds the depositors' ADA and tUSD. No orders are out, so deposits and withdrawals are open.",
      txs: [tx("State after the first deposit", c.tx.before)],
      core: c.vault.beforeF2,
      gates: { you: "open", venues: "open", book: "open" },
      pills: [],
      lit: [],
      flows: [],
    },
    {
      title: "The agent opens a trade",
      text: "One order to each venue. The script checked that if both fill at their limits the vault loses nothing and gains at least the minimum, that each limit sits within the band of its pool's price, and that both orders pay only the vault.",
      txs: [tx("Open", c.tx.open)],
      core: c.vault.during,
      gates: { you: "closed", venues: "open", book: "open" },
      pills: [...pill("sundae", c.legs.sundae, "out", "agent"), ...pill("minswap", c.legs.minswap, "out", "agent")],
      lit: ["minswap", "sundae"],
      flows: [{ k: "minswap", dir: "out" }, { k: "sundae", dir: "out" }],
    },
    {
      title: "Both venues fill",
      text: "Each venue's batcher fills its order and pays the proceeds to the vault's own address, not to the agent.",
      txs: [tx("SundaeSwap fill", c.tx.sundae), tx("Minswap fill", c.tx.minswap)],
      core: c.vault.during,
      gates: { you: "closed", venues: "open", book: "open" },
      pills: [...pill("sundae", c.returned.sundae, "back", "gain"), ...pill("minswap", c.returned.minswap, "back", "gain")],
      lit: ["minswap", "sundae"],
      flows: [{ k: "minswap", dir: "in" }, { k: "sundae", dir: "in" }],
    },
    {
      title: `Settled: ${sig(f2.lovelace, "ADA")}, ${sig(f2.token, "tUSD")}`,
      text: "The returns join the vault and the trade settles. The script valued it at the least favourable pool price before booking it. Depositors now get an exit window.",
      txs: [tx("Merge", c.tx.merge)],
      core: c.vault.afterF2,
      gates: { you: "open", venues: "closed", book: "open" },
      pills: [],
      lit: ["you"],
      flows: [],
    },
    {
      title: `Order-book arbitrage: ${sig(f1, "ADA")}`,
      text: "One transaction takes two crossing orders off the order book; the team's own market simulator posted both. The script checks only the result: no less of either asset, and at least the minimum profit.",
      txs: [tx("Arbitrage", c.tx.arbitrage)],
      core: c.vault.afterF1,
      gates: { you: "open", venues: "closed", book: "open" },
      pills: [{ id: "arb", venue: "book", where: "back", text: sig(f1, "ADA"), tone: "gain" }],
      lit: ["book"],
      flows: [{ k: "book", dir: "in" }],
    },
  ];
}

function liveGates(status: Status): Gates {
  const you: Gate = status.deposits || status.withdrawals ? "open" : "closed";
  if (status.tone === "halt") return { you, venues: "halt", book: "halt" };
  if (status.tone === "paused") return { you, venues: "closed", book: "closed" };
  return { you, venues: status.tone === "wait" ? "closed" : "open", book: "open" };
}

export function Cockpit({ live }: { live: Live }) {
  const { data, pools, now, extras } = live;
  const reduce = useReducedMotion();
  const [step, setStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const steps = useMemo(() => (live.cycle.cycle ? replaySteps(live.cycle.cycle) : null), [live.cycle.cycle]);

  useEffect(() => {
    if (step === null || !playing || !steps) return;
    if (step >= steps.length - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setStep(step + 1), 5600);
    return () => clearTimeout(t);
  }, [step, playing, steps]);

  const s = live.limits?.s ?? null;
  const st = data?.vault.state;
  const status = st
    ? vaultStatus({ paused: data?.vault.settings ? data.vault.settings.current.paused : null, pending: st.pending, windowEnd: st.window?.windowEnd ?? null, haltedUntil: st.haltedUntil, tradeAfter: st.tradeAfter }, now)
    : null;
  const sundaeAddr = extras.sundae?.orderAddress;

  const cur = step !== null && steps ? steps[step]! : null;
  const gates: Gates = cur ? cur.gates : status ? liveGates(status) : { you: "open", venues: "open", book: "open" };
  const core: Value | null = cur ? cur.core : data ? { lovelace: data.vault.lovelace, token: data.vault.token } : null;
  const livePills: Pill[] = (data?.vault.books ?? []).map((b, i) => ({
    id: `live-${i}`,
    venue: b.address === sundaeAddr ? "sundae" : "minswap",
    where: "out",
    text: `Order: ${adaTok({ lovelace: b.lovelace, token: b.token })}`,
    tone: "agent",
  }));
  const pills = cur ? cur.pills : livePills;
  const lit = cur ? cur.lit : livePills.length ? (["minswap", "sundae"] as const) : [];
  // Pulses follow what each step's transactions did: orders out, proceeds back. Live,
  // they show only orders the vault has out now.
  const flows: Flow[] = cur ? cur.flows : livePills.map((p) => ({ k: p.venue, dir: "out" }));
  // The agent moves only in the replay; live, the page shows where it may act, not that it is acting.
  const agentStill = !cur;

  const periodLive = st && st.periodEnd > BigInt(now);
  const lossUsed = periodLive ? st!.periodLoss : 0n;

  const poolPrice = (v: "minswap" | "sundae") => {
    if (cur) return v === "sundae" ? "fixed-price pool" : "constant-product pool";
    const r = pools?.[v];
    return r?.ok ? `${price(r.value.price.num, r.value.price.den)} tUSD per ADA` : r === null || (!pools && !live.read.error) ? "reading price" : "price not read";
  };

  return (
    <figure className={`cockpit${cur ? " is-replay" : ""}`} aria-labelledby="cockpit-cap">
      <div className="cockpit-stage">
        <svg viewBox={`0 0 ${W} ${H}`} className="cockpit-svg" aria-hidden="true">
          <defs>
            <path id="ring-top" d={`M ${C.x - R - 12} ${C.y} A ${R + 12} ${R + 12} 0 0 1 ${C.x + R + 12} ${C.y}`} />
            <path id="ring-bottom" d={`M ${C.x - R - 24} ${C.y} A ${R + 24} ${R + 24} 0 0 0 ${C.x + R + 24} ${C.y}`} />
          </defs>

          {/* Spokes: from the pool, through the line, to whoever is outside. */}
          {(["you", "minswap", "sundae", "book"] as const).map((k) => {
            const e = spoke(k);
            const g = k === "you" ? gates.you : k === "book" ? gates.book : gates.venues;
            return <line key={k} x1={e.x0} y1={e.y0} x2={e.x1} y2={e.y1} className={`spoke spoke-${g}${(lit as readonly string[]).includes(k) ? " spoke-lit" : ""}`} />;
          })}

          {/* Value pulses: two soft lights per flow, along the spoke, through the gate. */}
          {!reduce &&
            flows.map((f) => {
              const e = spoke(f.k);
              const [a, b] = f.dir === "out" ? [[e.x0, e.y0], [e.x1, e.y1]] : [[e.x1, e.y1], [e.x0, e.y0]];
              const vars = { "--x0": `${a![0]}px`, "--y0": `${a![1]}px`, "--x1": `${b![0]}px`, "--y1": `${b![1]}px` } as CSSProperties;
              return (
                <g key={`${step}-${f.k}-${f.dir}`} className={`fx-flow fx-flow-${f.dir}`} style={vars}>
                  {[0, 1].map((i) => (
                    <g key={i}>
                      <circle r={11} className="fx-pulse fx-pulse-halo" style={{ animationDelay: `${i * 1.05}s` }} />
                      <circle r={5.5} className="fx-pulse" style={{ animationDelay: `${i * 1.05}s` }} />
                    </g>
                  ))}
                </g>
              );
            })}

          {/* A soft light in the pool; it swells when a step changes what the vault holds. */}
          <defs>
            <radialGradient id="fx-bloom">
              <stop offset="0" stopColor="rgb(47 84 255)" stopOpacity="0.22" />
              <stop offset="0.55" stopColor="rgb(0 170 220)" stopOpacity="0.08" />
              <stop offset="1" stopColor="rgb(0 170 220)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle key={`bloom-${step ?? "live"}`} cx={C.x} cy={C.y} r={150} fill="url(#fx-bloom)" className="fx-bloom" />

          {/* The script: one line around the pool. */}
          <motion.circle
            cx={C.x}
            cy={C.y}
            r={R}
            className={`fence${gates.venues === "halt" ? " fence-halt" : ""}`}
            initial={reduce ? false : { pathLength: 0, rotate: -90 }}
            animate={{ pathLength: 1, rotate: -90 }}
            style={{ transformOrigin: `${C.x}px ${C.y}px` }}
            transition={{ duration: 2.2, ease: [0.33, 0, 0.2, 1] }}
          />


          {s && (
            <g className="ring-text">
              <text>
                <textPath href="#ring-top" startOffset="25%" textAnchor="middle">
                  {`${units(s.maxLegLovelace, 0)} ADA max, ${(Number(s.maxPriceDeviationBps) / 100).toString()}% from pool`}
                </textPath>
              </text>
              <text>
                <textPath href="#ring-top" startOffset="75%" textAnchor="middle">
                  Paired: a gain if both fill
                </textPath>
              </text>
              <text>
                <textPath href="#ring-bottom" startOffset="24%" textAnchor="middle">
                  {st ? `Loss stop ${units(s.maxLossPerPeriod, 0)} ADA a day: ${units(lossUsed, 2)} used` : `Loss stop ${units(s.maxLossPerPeriod, 0)} ADA a day`}
                </textPath>
              </text>
              <text>
                <textPath href="#ring-bottom" startOffset="76%" textAnchor="middle">
                  Arbitrage must end richer
                </textPath>
              </text>
            </g>
          )}

          {(["you", "minswap", "sundae", "book"] as const).map((k) => {
            const g = GATE[k];
            const state = k === "you" ? gates.you : k === "book" ? gates.book : gates.venues;
            return (
              <g key={k} transform={`translate(${g.x} ${g.y}) rotate(${g.rot})`} className={`gate gate-${state}`}>
                <rect x={-19} y={-9} width={6} height={18} rx={2} />
                <rect x={13} y={-9} width={6} height={18} rx={2} />
                <motion.rect
                  x={-13}
                  y={-3.5}
                  width={26}
                  height={7}
                  rx={1.5}
                  className="gate-bar"
                  initial={false}
                  animate={{ scaleX: state === "open" ? 0 : 1, opacity: state === "open" ? 0 : 1 }}
                  transition={{ duration: reduce ? 0 : 0.9, ease: [0.22, 1, 0.36, 1] }}
                />
              </g>
            );
          })}

          {/* The agent, inside the line. */}
          <circle cx={C.x} cy={C.y} r={ORBIT} className="orbit-path" />
          <g className={`orbit${agentStill || reduce ? " orbit-still" : ""}`} style={{ transformOrigin: `${C.x}px ${C.y}px` }}>
            <g className="agent" style={{ transformOrigin: `${C.x}px ${C.y - ORBIT}px` }}>
              {agentStill && <title>{agentIdle(live.cycle.cycle?.lastDecision ?? null)}</title>}
              <circle cx={C.x} cy={C.y - ORBIT} r={13} className={`agent-dot${agentStill ? " agent-dot-still" : ""}`} />
              <circle cx={C.x} cy={C.y - ORBIT} r={4} className="agent-eye" />
              <text x={C.x} y={C.y - ORBIT - 21} textAnchor="middle" className="agent-label">
                Agent
              </text>
            </g>
          </g>
        </svg>

        <p className="cockpit-key">
          <span className="key-line" aria-hidden="true" />
          The blue line is the vault script. Value crosses it only at the gates<span className="key-more">, and only within the limits written on it</span>.
        </p>

        <div className="core" style={at(C.x, C.y)}>
          {core ? (
            <>
              <p className="core-ada">
                <Ticker v={core.lovelace} />
                <span className="core-u"> ADA</span>
              </p>
              <p className="core-tok">
                <Ticker v={core.token} />
                <span className="core-u"> tUSD</span>
              </p>
              <p className="core-k">{cur ? "in the vault then" : "in the vault"}</p>
            </>
          ) : live.read.error ? (
            <>
              <p className="core-k">Vault not read</p>
              <button type="button" className="link-btn core-retry" onClick={live.retry} title={live.read.error}>
                Try again
              </button>
            </>
          ) : (
            <p className="core-k">Reading the vault</p>
          )}
        </div>

        <Node k="you" lit={(lit as readonly string[]).includes("you")} title="Depositors" sub={gates.you === "open" ? "may deposit and withdraw" : "wait while a trade is in progress"} />
        <Node k="minswap" lit={(lit as readonly string[]).includes("minswap")} title="Minswap V2" sub={poolPrice("minswap")} />
        <Node k="sundae" lit={(lit as readonly string[]).includes("sundae")} title="SundaeSwap v4" sub={poolPrice("sundae")} />
        <Node k="book" lit={(lit as readonly string[]).includes("book")} title="Order book" sub="crossing orders" />

        <AnimatePresence>
          {pills.map((p) => {
            const pos = PILL[p.venue][p.where];
            return (
              <motion.span
                key={p.id + p.where}
                className={`pill pill-${p.tone}`}
                style={{ ...at(pos.x, pos.y), x: "-50%", y: "-50%" }}
                initial={reduce ? false : { opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.5 } }}
                transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
              >
                {p.text}
              </motion.span>
            );
          })}
        </AnimatePresence>
      </div>

      {s && (
        <ul className="ring-legend" aria-label="Limits written on the line">
          <li>{`${units(s.maxLegLovelace, 0)} ADA max out, priced within ${(Number(s.maxPriceDeviationBps) / 100).toString()}% of the pool`}</li>
          <li>{`Paired orders: if both fill, no loss and at least ${units(s.minProfitLovelace, 0)} ADA or ${units(s.minProfitToken, 1)} tUSD gained`}</li>
          <li>{st ? `Loss stop ${units(s.maxLossPerPeriod, 0)} ADA a day, ${units(lossUsed, 2)} used` : `Loss stop ${units(s.maxLossPerPeriod, 0)} ADA a day`}</li>
          <li>{`Arbitrage must gain at least ${units(s.minProfitLovelace, 0)} ADA or ${units(s.minProfitToken, 1)} tUSD`}</li>
        </ul>
      )}

      <figcaption id="cockpit-cap" className="cockpit-cap">
        {cur && steps ? (
          <Replay
            step={step!}
            steps={steps}
            fromRecord={live.cycle.cycle?.from === "record"}
            playing={playing}
            onStep={(i) => (setPlaying(false), setStep(i))}
            onPlay={() => setPlaying(!playing)}
            onExit={() => (setStep(null), setPlaying(false))}
          />
        ) : (
          <LiveCaption status={status} readError={live.read.error} onRetry={live.retry} now={now} canReplay={!!steps} replayError={live.cycle.error} onReplay={() => (setStep(0), setPlaying(!reduce))} lastDecision={live.cycle.cycle?.lastDecision ?? null} />
        )}
      </figcaption>
    </figure>
  );
}

function Node({ k, title, sub, lit }: { k: keyof typeof NODE; title: string; sub: string; lit: boolean }) {
  const n = NODE[k];
  return (
    <div className={`node node-${k}${lit ? " node-lit" : ""}`} style={at(n.x, n.y)}>
      <span className="node-t">{title}</span>
      <span className="node-s">{sub}</span>
    </div>
  );
}

function LiveCaption({
  status,
  readError,
  onRetry,
  now,
  canReplay,
  replayError,
  onReplay,
  lastDecision,
}: {
  status: Status | null;
  readError: string | null;
  onRetry: () => void;
  now: number;
  canReplay: boolean;
  replayError: string | null;
  onReplay: () => void;
  lastDecision: number | null;
}) {
  const title: Record<Status["tone"], string> = {
    ready: "no trade in progress",
    wait: "exit window",
    active: "a trade is in progress",
    halt: "trading halted",
    paused: "paused by the operator",
  };
  const what: Record<Status["tone"], string> = {
    ready: `Deposits and withdrawals are open. ${agentIdle(lastDecision)}`,
    wait: "A trade just settled. Depositors may leave before the agent may trade again.",
    active: "Orders are out at Minswap and SundaeSwap. Deposits and withdrawals reopen when the trade settles.",
    halt: "The period's loss limit is used up. No trading until the period ends; withdrawals stay open.",
    paused: "The operator has paused trading and deposits. Withdrawals stay open.",
  };
  return (
    <div className="cap-live">
      <div className="cap-now" aria-live="polite">
        <p className="cap-title">
          <span className={`cap-dot tone-${status?.tone ?? "off"}`} aria-hidden="true" />
          Now: {status ? title[status.tone] : readError ? "not read" : "reading the vault"}
          {status?.until != null && (
            <span className="cap-count tnum">
              {" "}
              for {duration(status.until - now)}, until {when(status.until)}
            </span>
          )}
        </p>
        {readError && !status ? (
          <p className="cap-text">
            The vault could not be read from preprod just now ({readError}).{" "}
            <button type="button" className="link-btn" onClick={onRetry}>
              Try again
            </button>
          </p>
        ) : (
          <p className="cap-text">{status ? what[status.tone] : "The picture follows the vault's state on chain."}</p>
        )}
      </div>
      <button type="button" className="btn btn-replay" onClick={canReplay ? onReplay : onRetry} disabled={!canReplay && !replayError} title={replayError ?? undefined}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M4.5 3.2v9.6L12.5 8z" fill="currentColor" />
        </svg>
        {canReplay ? `Replay the ${TRADES_DAY} trades` : replayError ? "Trades not read: try again" : "Reading the trades"}
      </button>
    </div>
  );
}

function Replay({
  step,
  steps,
  fromRecord,
  playing,
  onStep,
  onPlay,
  onExit,
}: {
  step: number;
  steps: Step[];
  fromRecord: boolean;
  playing: boolean;
  onStep: (i: number) => void;
  onPlay: () => void;
  onExit: () => void;
}) {
  const s = steps[step]!;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && onExit();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onExit]);
  return (
    <div className="cap-replay">
      <div className="cap-now" aria-live="polite">
        <p className="cap-kicker tnum">
          Replay, step {step + 1} of {steps.length}, preprod {TRADES_DAY}
          {fromRecord && ", from the run record"}
        </p>
        {/* Every step's words sit in one grid cell, so the caption keeps the tallest step's height. */}
        <div className="cap-stack">
          {steps.map((x, i) => (
            <div key={i} className={i === step ? "is-on" : undefined} aria-hidden={i !== step}>
              <p className="cap-title">{x.title}</p>
              <p className="cap-text">{x.text}</p>
            </div>
          ))}
        </div>
        <p className="cap-txs">
          {s.txs.map((t) => (
            <TxLink key={t.hash} hash={t.hash} block={t.block} label={t.label} />
          ))}
        </p>
      </div>
      <div className="replay-ctl">
        <div className={`replay-dots${playing ? " is-playing" : ""}`} role="group" aria-label="Replay steps">
          {steps.map((x, i) => (
            <button key={i} type="button" className={i < step ? "done" : undefined} aria-label={`Step ${i + 1}: ${x.title}`} aria-current={i === step ? "step" : undefined} onClick={() => onStep(i)} />
          ))}
        </div>
        <button type="button" className="btn btn-quiet" onClick={() => onStep(Math.max(0, step - 1))} disabled={step === 0}>
          Previous
        </button>
        <button type="button" className="btn btn-quiet" onClick={step === steps.length - 1 ? () => onStep(0) : onPlay}>
          {step === steps.length - 1 ? "Again" : playing ? "Pause" : "Play"}
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => onStep(Math.min(steps.length - 1, step + 1))} disabled={step === steps.length - 1}>
          Next
        </button>
        <button type="button" className="btn btn-quiet" onClick={onExit}>
          Back to live
        </button>
      </div>
    </div>
  );
}

