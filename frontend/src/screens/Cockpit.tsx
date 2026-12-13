import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useCalm } from "../ui/calm";
import type { Live } from "../App";
import { duration, price, signed, units, vaultStatus, when, type Status } from "../ui/format";
import { Ticker } from "../ui/live";
import { readTx, type Cycle, type Value } from "../story/cycle";
import { advance, arrive, detect, IDLE, simulateKind, snapOf, type LiveEvent, type LiveKind, type Player, type Snap } from "../story/live";
import { simulatedReads } from "../lib/fixtures/live.synthetic";
import { ReplayTrack, Spark, type Cue, type TrackStep } from "./ReplayTrack";
import { LATEST, SIM_SALES } from "../story/record";
import { TxLink } from "../story/bits";
import { agentIdle } from "../ui/copy";

// One picture of the vault: the script drawn as a line around the pool, the
// agent inside it, the venues and depositors outside, and a gate on the line
// wherever value may cross. Live, it shows the State datum as last read; in
// replay it steps through the latest preprod trades (13 Dec), read from their
// transactions. A vault transaction seen between two reads plays once, live,
// with the same steps. The agent moves only in those: the page cannot see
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
  minswap: { out: { x: 122, y: C.y + 58 }, back: { x: C.x - 92, y: C.y + 40 } },
  sundae: { out: { x: W - 122, y: C.y + 58 }, back: { x: C.x + 92, y: C.y + 40 } },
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

// The hero's idle motion (r8.css, "R9"). A radar sweep turns once every SWEEP seconds from
// the top, clockwise; each node and its spoke brighten as it passes, so each waits by its
// angle. Each gate pair drifts a few degrees on its own slow beat. None of it carries data.
const SWEEP = 9;
const scan = (k: keyof typeof NODE) => {
  const deg = (Math.atan2(NODE[k].x - C.x, C.y - NODE[k].y) * 180) / Math.PI;
  return { "--scan": `${(((deg + 360) % 360) / 360) * SWEEP - SWEEP}s` } as CSSProperties;
};
const TRACK: Record<keyof typeof NODE, CSSProperties> = {
  you: { "--track-t": "13s", "--track-d": "-3s" } as CSSProperties,
  minswap: { "--track-t": "11s", "--track-d": "-8s" } as CSSProperties,
  sundae: { "--track-t": "17s", "--track-d": "-5s" } as CSSProperties,
  book: { "--track-t": "15s", "--track-d": "-12s" } as CSSProperties,
};

/** Value moving along a spoke: out from the vault to a venue, or back in. */
type Flow = { k: keyof typeof NODE; dir: "out" | "in" };

type Tx = { label: string; hash: string; block?: number };
export type Step = { title: string; text: string; note?: string; txs: Tx[]; core: Value; gates: Gates; pills: Pill[]; lit: ("minswap" | "sundae" | "book" | "you")[]; flows: Flow[]; cue: Cue };

/** A step is at rest when no trade is in progress: depositors may come and go. */
export const trackSteps = (steps: Step[]): TrackStep[] => steps.map((s) => ({ title: s.title, cue: s.cue, core: s.core, rest: s.gates.you === "open" }));

/** How long each replay step stays on the ring while it plays. */
export const STEP_MS = 4000;

const adaTok = (o: Value) =>
  o.token > 0n && o.lovelace > 3_000_000n ? `${units(o.lovelace, 2)} ADA + ${units(o.token, 2)} tUSD` : o.token > 0n ? `${units(o.token, 2)} tUSD` : `${units(o.lovelace, 2)} ADA`;
const sig = (v: bigint, unit: string) => `${signed(v)} ${unit}`;

const OPEN_TEXT =
  "The agent sends one order to each venue, and the script lets them out only because both pay the vault, each is priced close to its pool, and together they lose nothing and gain at least the minimum if both fill.";
const SETTLE_TEXT =
  "The returns join the vault and the trade settles, valued at the least favourable pool price, and depositors now get a window to leave before the next trade.";
const ARB_TEXT =
  "One transaction takes two crossing orders off the order book, both posted by the team's market simulator, and the script checks only that the vault ends with no less of either asset and at least the minimum profit.";

const orderPill = (venue: "minswap" | "sundae", o: Value | null, where: Pill["where"], tone: Pill["tone"]): Pill[] =>
  o ? [{ id: `${venue}-${where}`, venue, where, text: where === "out" ? `Order: ${adaTok(o)}` : `Back: ${adaTok(o)}`, tone }] : [];

const openStep = (core: Value, pills: Pill[], txs: Tx[]): Step => ({
  title: "The agent opens a trade",
  text: OPEN_TEXT,
  txs,
  core,
  gates: { you: "closed", venues: "open", book: "open" },
  pills,
  lit: ["minswap", "sundae"],
  flows: [{ k: "minswap", dir: "out" }, { k: "sundae", dir: "out" }],
  cue: { label: "Orders out", tone: "agent", icon: "out" },
});
const settleStep = (title: string, core: Value, txs: Tx[]): Step => ({
  title,
  text: SETTLE_TEXT,
  txs,
  core,
  gates: { you: "open", venues: "closed", book: "open" },
  pills: [],
  lit: ["you"],
  flows: [],
  cue: { label: "Settled", tone: "gain", icon: "check" },
});
const arbStep = (gain: string, core: Value, txs: Tx[]): Step => ({
  title: `Order-book arbitrage: ${gain}`,
  text: ARB_TEXT,
  txs,
  core,
  gates: { you: "open", venues: "closed", book: "open" },
  pills: [{ id: "arb", venue: "book", where: "back", text: gain, tone: "gain" }],
  lit: ["book"],
  flows: [{ k: "book", dir: "in" }],
  cue: { label: "Arbitrage", tone: "gain", icon: "swap" },
});

/** Who made the price gap a paired trade took, said where the replay narrates that trade. */
export type GapNote = { note: string; txs: readonly Tx[] };

export const GAP_13_DEC: GapNote = {
  note: "The team's simulator made this Minswap price gap: it sold 300 ADA, then 320 ADA, into the team's pool. After the first sale the agent declined this trade, because the gap did not yet cover the fees and the price impact.",
  txs: SIM_SALES,
};

/** The steps in the order the trades happened: the arbitrage came first on 13 Dec, last on 11 Dec. */
export function replaySteps(c: Cycle, gap?: GapNote): Step[] {
  const v = c.vault;
  const f2 = { lovelace: v.afterF2.lovelace - v.beforeF2.lovelace, token: v.afterF2.token - v.beforeF2.token };
  const f1 = v.afterF1.lovelace - v.beforeF1.lovelace;
  const tx = (label: string, t: { hash: string; block?: number }): Tx => ({ label, hash: t.hash, block: t.block });
  const rest: Step = {
    title: "No trade in progress",
    text: "The vault holds the depositors' ADA and tUSD, with no orders out, so anyone may deposit or withdraw.",
    txs: [tx(c.arbFirst ? "Vault state before the trades" : "State after the first deposit", c.tx.before)],
    core: c.arbFirst ? v.beforeF1 : v.beforeF2,
    gates: { you: "open", venues: "open", book: "open" },
    pills: [],
    lit: [],
    flows: [],
    cue: { label: "Vault at rest", tone: "script", icon: "rest" },
  };
  const open = openStep(v.during, [...orderPill("sundae", c.legs.sundae, "out", "agent"), ...orderPill("minswap", c.legs.minswap, "out", "agent")], [tx("Open", c.tx.open), ...(gap?.txs ?? [])]);
  const paired: Step[] = [
    gap ? { ...open, note: gap.note } : open,
    {
      title: "Both venues fill",
      text: "Each venue's batcher fills its order and pays the proceeds to the vault, never to the agent.",
      txs: [tx("SundaeSwap fill", c.tx.sundae), tx("Minswap fill", c.tx.minswap)],
      core: v.during,
      gates: { you: "closed", venues: "open", book: "open" },
      pills: [...orderPill("sundae", c.returned.sundae, "back", "gain"), ...orderPill("minswap", c.returned.minswap, "back", "gain")],
      lit: ["minswap", "sundae"],
      flows: [{ k: "minswap", dir: "in" }, { k: "sundae", dir: "in" }],
      cue: { label: "Both fill", tone: "script", icon: "in" },
    },
    settleStep(`Settled: ${sig(f2.lovelace, "ADA")}, ${sig(f2.token, "tUSD")}`, v.afterF2, [tx("Merge", c.tx.merge)]),
  ];
  const arb = arbStep(sig(f1, "ADA"), v.afterF1, [tx("Arbitrage", c.tx.arbitrage)]);
  return c.arbFirst ? [rest, arb, ...paired] : [rest, ...paired, arb];
}

const LIVE_WHAT: Record<LiveKind, string> = {
  open: "the agent opened a paired trade",
  settle: "a paired trade settled",
  arbitrage: "an order-book arbitrage",
  deposit: "a deposit",
  withdraw: "a withdrawal",
};
const LIVE_LABEL: Record<LiveKind, string> = { open: "Open", settle: "Merge", arbitrage: "Arbitrage", deposit: "Deposit", withdraw: "Withdrawal" };

/**
 * The new transaction's own step, built as the replay builds it, after a short
 * lead-in holding the vault as it was before. A paired settle shows no result:
 * the trade's result needs the read before its open, which this page may not have seen.
 */
function liveSteps(e: LiveEvent, now: Gates): [Step, Step] {
  const txs: Tx[] = [{ label: LIVE_LABEL[e.kind], hash: e.hash, block: e.block }];
  const da = e.after.lovelace - e.before.lovelace;
  const dt = e.after.token - e.before.token;
  let step: Step;
  if (e.kind === "open") {
    const pills = e.books.map((b, i): Pill => ({ id: `live-open-${i}`, venue: b.venue, where: "out", text: `Order: ${adaTok(b.value)}`, tone: "agent" }));
    step = openStep(e.after, pills, txs);
  } else if (e.kind === "settle") step = settleStep("The trade settles", e.after, txs);
  else if (e.kind === "arbitrage") step = arbStep(da === 0n && dt !== 0n ? sig(dt, "tUSD") : sig(da, "ADA"), e.after, txs);
  else {
    const dep = e.kind === "deposit";
    step = {
      title: `${dep ? "Deposit" : "Withdrawal"}: ${sig(da, "ADA")}${dt !== 0n ? `, ${sig(dt, "tUSD")}` : ""}`,
      text: dep
        ? "A depositor brings ADA and tUSD in through the Depositors gate, and the script mints their shares at the vault's price."
        : "A depositor returns shares, and the script lets their part of the vault out through the Depositors gate.",
      txs,
      core: e.after,
      gates: { ...now, you: "open" },
      pills: [],
      lit: ["you"],
      flows: [{ k: "you", dir: dep ? "in" : "out" }],
      cue: dep ? { label: "Deposit in", tone: "script", icon: "in" } : { label: "Withdrawal out", tone: "script", icon: "out" },
    };
  }
  const before: Gates = e.kind === "open" ? { you: "open", venues: "open", book: "open" } : e.kind === "settle" ? { you: "closed", venues: "open", book: "open" } : step.gates;
  return [{ ...step, core: e.before, gates: before, pills: [], lit: [], flows: [], cue: { label: "Before", tone: "script", icon: "rest" } }, step];
}

/** How long a live event's lead-in and its step stay on the ring. */
const LEAD_MS = 1400;
const LIVE_MS = 7600;

/**
 * Watches each refresh for a new vault transaction and plays it. In a dev build,
 * `?simulate-live=<kind>` feeds a fixture pair of reads through the same path.
 */
function useLiveTrades(live: Live, replayOn: boolean) {
  const [player, setPlayer] = useState<Player>(IDLE);
  const [read, setRead] = useState<Record<string, { time: number; block: number }>>({});
  const seen = useRef<Snap | null>(null);
  const replayRef = useRef(replayOn);
  replayRef.current = replayOn;
  const cycleRef = useRef(live.cycle.cycle);
  cycleRef.current = live.cycle.cycle;
  const vault = live.data?.vault ?? null;
  const sundae = live.extras.sundae?.orderAddress;
  const { provider } = live;

  useEffect(() => {
    if (!vault) return;
    const r = detect(seen.current, snapOf(vault, sundae), cycleRef.current, Date.now());
    seen.current = r.seen;
    const e = r.event;
    if (!e) return;
    setPlayer((p) => arrive(p, e, replayRef.current));
    // One read of the new transaction, for its time and block; the caption says "seen" until it lands.
    if (provider)
      readTx(provider, e.hash).then(
        (t) => setRead((m) => ({ ...m, [e.hash]: { time: t.time, block: t.block } })),
        () => {},
      );
  }, [vault, sundae, provider]);

  const sim = useMemo(() => (import.meta.env.DEV ? simulateKind(window.location.search, true) : null), []);
  const simDone = useRef(false);
  useEffect(() => {
    if (!import.meta.env.DEV || !sim || simDone.current) return;
    const pair = simulatedReads(sim, live.cycle.cycle);
    if (!pair) return;
    simDone.current = true;
    setTimeout(() => {
      const e = detect(pair[0], pair[1], cycleRef.current, Date.now(), true).event;
      if (e) setPlayer((p) => arrive(p, e, replayRef.current));
    }, 2500);
  }, [sim, live.cycle.cycle]);

  // A replay just ended: play what waited.
  useEffect(() => {
    if (!replayOn) setPlayer((p) => (!p.playing && p.queue.length ? advance(p, false) : p));
  }, [replayOn]);

  const [phase, setPhase] = useState(0);
  useEffect(() => {
    if (!player.playing) return;
    setPhase(0);
    const a = setTimeout(() => setPhase(1), LEAD_MS);
    const b = setTimeout(() => setPlayer((p) => advance(p, replayRef.current)), LEAD_MS + LIVE_MS);
    return () => (clearTimeout(a), clearTimeout(b));
  }, [player.playing]);

  const playing = player.playing && read[player.playing.hash] ? { ...player.playing, ...read[player.playing.hash] } : player.playing;
  return { playing, phase, waiting: player.queue.length, skip: () => setPlayer((p) => advance(p, false)) };
}

function liveGates(status: Status): Gates {
  const you: Gate = status.deposits || status.withdrawals ? "open" : "closed";
  if (status.tone === "halt") return { you, venues: "halt", book: "halt" };
  if (status.tone === "paused") return { you, venues: "closed", book: "closed" };
  return { you, venues: status.tone === "wait" ? "closed" : "open", book: "open" };
}

export function Cockpit({ live }: { live: Live }) {
  const { data, pools, now, extras } = live;
  const reduce = useCalm();
  const [step, setStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const replayed = live.latest;
  const steps = useMemo(() => (replayed.cycle ? replaySteps(replayed.cycle, replayed.cycle.day === LATEST.day ? GAP_13_DEC : undefined) : null), [replayed.cycle]);

  useEffect(() => {
    if (step === null || !playing || !steps) return;
    if (step >= steps.length - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setStep(step + 1), STEP_MS);
    return () => clearTimeout(t);
  }, [step, playing, steps]);

  const s = live.limits?.s ?? null;
  const st = data?.vault.state;
  const status = st
    ? vaultStatus({ paused: data?.vault.settings ? data.vault.settings.current.paused : null, pending: st.pending, windowEnd: st.window?.windowEnd ?? null, haltedUntil: st.haltedUntil, tradeAfter: st.tradeAfter }, now)
    : null;
  const sundaeAddr = extras.sundae?.orderAddress;

  const lt = useLiveTrades(live, step !== null);
  const liveCur = step === null && lt.playing ? liveSteps(lt.playing, status ? liveGates(status) : { you: "open", venues: "open", book: "open" })[lt.phase]! : null;
  const cur = step !== null && steps ? steps[step]! : liveCur;
  const mode: "live" | "replay" | "event" = step !== null && steps ? "replay" : liveCur ? "event" : "live";
  const exitReplay = () => (setStep(null), setPlaying(false));
  const atEnd = !!steps && step === steps.length - 1;
  const replayLabel = steps ? `Replay the last trades (${replayed.cycle!.day})` : replayed.error ? "Trades not read: try again" : "Reading the trades";
  const modeLabels = [replayLabel, "Exit replay", "Back to live"];
  const modeLabel = modeLabels[mode === "live" ? 0 : mode === "replay" ? 1 : 2]!;
  useEffect(() => {
    if (mode !== "replay") return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && (setStep(null), setPlaying(false));
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [mode]);
  const frame = step !== null ? `r${step}` : lt.playing ? `l${lt.playing.hash}-${lt.phase}` : "live";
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
  // The agent moves only in the replay and in a trade just seen; otherwise the page shows where it may act, not that it is acting.
  const agentStill = !cur || (liveCur !== null && (lt.playing!.kind === "deposit" || lt.playing!.kind === "withdraw"));

  const periodLive = st && st.periodEnd > BigInt(now);
  const lossUsed = periodLive ? st!.periodLoss : 0n;

  const poolPrice = (v: "minswap" | "sundae") => {
    if (step !== null) return v === "sundae" ? "fixed-price pool" : "constant-product pool";
    const r = pools?.[v];
    return r?.ok ? `${price(r.value.price.num, r.value.price.den)} tUSD per ADA` : r === null || (!pools && !live.read.error) ? "reading price" : "price not read";
  };

  return (
    <figure className={`cockpit mode-${mode}${cur ? " is-replay" : ""}`} aria-labelledby="cockpit-cap">
      <div className="cockpit-stage">
        <p className="mode-badge" aria-live="polite">
          <span className="mode-dot" aria-hidden="true" />
          {mode === "replay" ? `Replay · ${replayed.cycle!.day}` : mode === "event" ? "Live · new trade" : "Live"}
        </p>
        <div className="radar" aria-hidden="true" />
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
          {(["you", "minswap", "sundae", "book"] as const).map((k) => {
            const e = spoke(k);
            return <line key={`scan-${k}`} x1={e.x0} y1={e.y0} x2={e.x1} y2={e.y1} className="spoke-scan" style={scan(k)} />;
          })}

          {/* Value pulses: two soft lights per flow, along the spoke, through the gate. */}
          {!reduce &&
            flows.map((f) => {
              const e = spoke(f.k);
              const [a, b] = f.dir === "out" ? [[e.x0, e.y0], [e.x1, e.y1]] : [[e.x1, e.y1], [e.x0, e.y0]];
              const vars = { "--x0": `${a![0]}px`, "--y0": `${a![1]}px`, "--x1": `${b![0]}px`, "--y1": `${b![1]}px` } as CSSProperties;
              return (
                <g key={`${frame}-${f.k}-${f.dir}`} className={`r7-flow r7-flow-${f.dir}`} style={vars}>
                  {[0, 1].map((i) => (
                    <g key={i}>
                      <circle r={11} className="r7-pulse r7-pulse-halo" style={{ animationDelay: `${i * 1.05}s` }} />
                      <circle r={5.5} className="r7-pulse" style={{ animationDelay: `${i * 1.05}s` }} />
                    </g>
                  ))}
                </g>
              );
            })}

          {/* A soft light in the pool; it swells when a step changes what the vault holds. */}
          <defs>
            <radialGradient id="r7-bloom">
              <stop offset="0" stopColor="rgb(47 84 255)" stopOpacity="0.22" />
              <stop offset="0.55" stopColor="rgb(0 170 220)" stopOpacity="0.08" />
              <stop offset="1" stopColor="rgb(0 170 220)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle key={`bloom-${frame}`} cx={C.x} cy={C.y} r={150} fill="url(#r7-bloom)" className="r7-bloom" />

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
              <g key={k} className="gate-track" style={{ ...TRACK[k], transformOrigin: `${C.x}px ${C.y}px` }}>
                <g transform={`translate(${g.x} ${g.y}) rotate(${g.rot})`} className={`gate gate-${state}`}>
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
              </g>
            );
          })}

          {/* The agent, inside the line. */}
          <circle cx={C.x} cy={C.y} r={ORBIT} className="orbit-path" />
          <g className={`orbit${agentStill || reduce ? " orbit-still" : ""}`} style={{ transformOrigin: `${C.x}px ${C.y}px` }}>
            <g className="agent" style={{ transformOrigin: `${C.x}px ${C.y - ORBIT}px` }}>
              {agentStill && <title>{agentIdle(replayed.cycle?.lastDecision ?? null)}</title>}
              <circle cx={C.x} cy={C.y - ORBIT} r={13} className={`agent-dot${agentStill ? " agent-dot-still" : ""}`} />
              <circle cx={C.x} cy={C.y - ORBIT} r={4} className="agent-eye" />
              <text x={C.x} y={C.y - ORBIT - 21} textAnchor="middle" className="agent-label">
                Agent
              </text>
            </g>
          </g>
        </svg>

        {step !== null && steps && <Spark steps={trackSteps(steps)} step={step} />}

        <p className="cockpit-key">
          <span className="key-line" aria-hidden="true" />
          The blue line is the vault script. Value crosses it only at the gates<span className="key-more">, and only within the guardrails written on it</span>.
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
              <p className="core-k">{step !== null ? "in the vault then" : "in the vault"}</p>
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
        <div className="cap-grid">
          {/* The track's row is always there, empty when live, so a replay moves nothing. */}
          <div className={`rprog${mode === "live" ? " rprog-off" : ""}`} aria-hidden={mode === "live" || undefined}>
            {mode === "replay" && steps ? (
              <ReplayTrack steps={trackSteps(steps)} step={step!} playing={playing} ms={steps.map(() => STEP_MS)} onStep={setStep} />
            ) : mode === "event" && lt.playing ? (
              <ReplayTrack steps={trackSteps(liveSteps(lt.playing, { you: "open", venues: "open", book: "open" }))} step={lt.phase} playing ms={[LEAD_MS, LIVE_MS]} />
            ) : (
              <div className="rtrack">
                <span className="rseg">
                  <span className="rseg-bar" />
                  <span className="rseg-lab">&nbsp;</span>
                </span>
              </div>
            )}
          </div>
          {mode === "replay" && steps ? (
            <ReplayCaption step={step!} steps={steps} fromRecord={replayed.cycle?.from === "record"} waiting={lt.waiting} onWatch={exitReplay} />
          ) : mode === "event" && lt.playing ? (
            <LivePlay event={lt.playing} step={liveCur!} now={now} />
          ) : (
            <LiveCaption status={status} readError={live.read.error} onRetry={live.retry} now={now} lastDecision={replayed.cycle?.lastDecision ?? null} />
          )}
          <div className="cap-ctl">
            <button
              type="button"
              className="btn btn-replay btn-mode"
              onClick={mode === "replay" ? exitReplay : mode === "event" ? lt.skip : steps ? () => (setStep(0), setPlaying(!reduce)) : live.retry}
              disabled={mode === "live" && !steps && !replayed.error}
              title={mode === "live" ? (replayed.error ?? undefined) : undefined}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d={mode === "live" ? "M4.5 3.2v9.6L12.5 8z" : "M4 4l8 8M12 4l-8 8"} fill={mode === "live" ? "currentColor" : "none"} stroke="currentColor" strokeWidth={mode === "live" ? 0 : 1.8} strokeLinecap="round" />
              </svg>
              {/* Every label in one cell, so the button keeps the longest one's width. */}
              <span className="btn-stack">
                {modeLabels.map((l) => (
                  <span key={l} className={l === modeLabel ? "is-on" : undefined} aria-hidden={l !== modeLabel || undefined}>
                    {l}
                  </span>
                ))}
              </span>
            </button>
            <button
              type="button"
              className={`btn btn-quiet btn-icon${mode === "replay" ? "" : " is-off"}`}
              aria-hidden={mode !== "replay" || undefined}
              tabIndex={mode === "replay" ? undefined : -1}
              aria-label={atEnd ? "Play again" : playing ? "Pause" : "Play"}
              onClick={atEnd ? () => (setStep(0), setPlaying(true)) : () => setPlaying(!playing)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d={atEnd ? "M3.5 8a4.5 4.5 0 1 0 1.3-3.2M3.5 2.8v2.4h2.4" : playing ? "M5 3.5v9M11 3.5v9" : "M4.5 3.2v9.6L12.5 8z"} fill={!atEnd && !playing ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </div>
      </figcaption>
    </figure>
  );
}

function Node({ k, title, sub, lit }: { k: keyof typeof NODE; title: string; sub: string; lit: boolean }) {
  const n = NODE[k];
  return (
    <div className={`node node-${k}${lit ? " node-lit" : ""}`} style={{ ...at(n.x, n.y), ...scan(k) }}>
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
  lastDecision,
}: {
  status: Status | null;
  readError: string | null;
  onRetry: () => void;
  now: number;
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
    wait: "A trade just settled, and depositors may leave before the agent trades again.",
    active: "Orders are out at Minswap and SundaeSwap, and deposits and withdrawals reopen when the trade settles.",
    halt: "The period's loss limit is used up, so there is no trading until the period ends. Withdrawals stay open.",
    paused: "The operator has paused trading and deposits, and withdrawals stay open.",
  };
  return (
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
  );
}

function LivePlay({ event, step, now }: { event: LiveEvent; step: Step; now: number }) {
  const t = event.time ?? event.seenAt;
  return (
    <div className="cap-now cap-livetrade" aria-live="polite">
      <p className="cap-kicker tnum">
        Live: {LIVE_WHAT[event.kind]}, {event.time === null ? "seen " : ""}
        {duration(Math.max(0, now - t))} ago{event.simulated && " (simulated in a dev build)"}
      </p>
      <p className="cap-title">{step.title}</p>
      <p className="cap-text">{step.text}</p>
      <p className="cap-txs">
        <TxLink hash={event.hash} block={event.block} label={LIVE_LABEL[event.kind]} />
      </p>
    </div>
  );
}

function ReplayCaption({ step, steps, fromRecord, waiting, onWatch }: { step: number; steps: Step[]; fromRecord: boolean; waiting: number; onWatch: () => void }) {
  const s = steps[step]!;
  return (
    <div className="cap-now" aria-live="polite">
      <p className="cap-kicker tnum">
        {step + 1} of {steps.length}: {s.cue.label}
        {fromRecord && ", from the run record"}
        {waiting > 0 && (
          <button type="button" className="live-chip" onClick={onWatch}>
            <span className="cap-dot tone-active" aria-hidden="true" />
            New trade, watch
          </button>
        )}
      </p>
      {/* Every step's words sit in one grid cell, so the caption keeps the tallest step's height. */}
      <div className="cap-stack">
        {steps.map((x, i) => (
          <div key={i} className={i === step ? "is-on" : undefined} aria-hidden={i !== step}>
            <p className="cap-title">{x.title}</p>
            <p className="cap-text">{x.text}</p>
            {x.note && <p className="cap-text cap-note">{x.note}</p>}
          </div>
        ))}
      </div>
      <p className="cap-txs">
        {s.txs.map((t) => (
          <TxLink key={t.hash} hash={t.hash} block={t.block} label={t.label} />
        ))}
      </p>
    </div>
  );
}
