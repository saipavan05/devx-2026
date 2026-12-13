// "Watch the trades": the two 11 Dec preprod trades as a short animated film in
// a modal. The beats come from story/film.ts, so every figure is the replay's.
// The 3D scene loads only when WebGL works and motion is welcome; otherwise
// the 2D graphic below plays, or shows still frames under reduced motion.
// This whole file is loaded on demand from Replay.
import { Component, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { useCalm } from "../ui/calm";
import type { Cycle, Value } from "../story/cycle";
import { filmBeats, type Beat, type Node } from "../story/film";
import { TRADES_DAY } from "../story/record";
import { explorerUrl, units } from "../ui/format";

const Film3D = lazy(() => import("./TradeFilm3D"));

export const BEAT_MS = 3400;
export type Clock = MutableRefObject<{ beat: number; t: number }>;

const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));
const span = (t: number, a: number, b: number) => ease((t - a) / (b - a));

function webgl(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

/** Re-render on each animation frame while `on`, returning the clock's t. */
export function useClockT(clock: Clock, on: boolean, beat: number): number {
  const [t, setT] = useState(clock.current.t);
  useEffect(() => {
    if (!on) {
      setT(clock.current.t);
      return;
    }
    let raf = 0;
    const tick = () => {
      setT(clock.current.t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [clock, on, beat]);
  return t;
}

export default function TradeFilm({ cycle, onClose }: { cycle: Cycle; onClose: () => void }) {
  const beats = useMemo(() => filmBeats(cycle), [cycle]);
  const n = beats.length;
  const still = !!useCalm();
  const [gl] = useState(webgl);
  const [beat, setBeat] = useState(0);
  const [playing, setPlaying] = useState(!still);
  const clock = useRef({ beat: 0, t: still ? 1 : 0 });
  const bar = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [vertical, setVertical] = useState(() => window.matchMedia("(max-width: 640px)").matches);

  useEffect(() => {
    const m = window.matchMedia("(max-width: 640px)");
    const on = () => setVertical(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);

  const paint = useCallback(() => {
    const c = clock.current;
    if (bar.current) bar.current.style.transform = `scaleX(${(c.beat + c.t) / n})`;
  }, [n]);

  // The clock: t runs 0..1 across a beat, then the next beat starts.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const c = clock.current;
      c.t += (now - last) / BEAT_MS;
      last = now;
      if (c.t >= 1) {
        if (c.beat < n - 1) {
          c.beat += 1;
          c.t = 0;
          setBeat(c.beat);
        } else {
          c.t = 1;
          setPlaying(false);
        }
      }
      paint();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, n, paint]);

  const go = useCallback(
    (i: number) => {
      const b = Math.max(0, Math.min(n - 1, i));
      clock.current = { beat: b, t: still || !playing ? 1 : 0 };
      setBeat(b);
      paint();
    },
    [n, still, playing, paint],
  );
  const toggle = () => {
    if (!playing) clock.current = { beat: clock.current.beat === n - 1 && clock.current.t >= 1 ? 0 : clock.current.beat, t: 0 };
    if (!playing) setBeat(clock.current.beat);
    setPlaying((p) => !p);
  };

  // Scroll lock, focus in, focus back out.
  useLayoutEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const html = document.documentElement;
    const prev = [html.style.overflow, document.body.style.overflow];
    html.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    closeBtn.current?.focus();
    paint();
    return () => {
      [html.style.overflow, document.body.style.overflow] = prev;
      back?.focus?.();
    };
  }, [paint]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowRight") go(clock.current.beat + 1);
    else if (e.key === "ArrowLeft") go(clock.current.beat - 1);
    else if (e.key === "Tab" && panel.current) {
      const f = [...panel.current.querySelectorAll<HTMLElement>("a[href], button:not(:disabled)")];
      if (!f.length) return;
      const [first, last] = [f[0]!, f[f.length - 1]!];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const b = beats[beat]!;
  const flat = <FilmSvg beats={beats} beat={beat} clock={clock} vertical={vertical} still={still} playing={playing} />;

  return createPortal(
    <div className="tf-modal" role="dialog" aria-modal="true" aria-labelledby="tf-title" onKeyDown={onKey}>
      <div className="tf-scrim" onClick={onClose} aria-hidden="true" />
      <div className="tf-panel" ref={panel} data-beat={b.id}>
        <header className="tf-head">
          <div>
            <span className="tf-eyebrow">
              Preprod, {TRADES_DAY} · {cycle.from === "chain" ? "figures read from the chain" : "figures from the agent's run record"}
            </span>
            <h2 id="tf-title">{b.trade === 1 ? "Trade 1: paired orders at two DEXes" : "Trade 2: order-book arbitrage"}</h2>
          </div>
          <button type="button" className="tf-close" ref={closeBtn} onClick={onClose} aria-label="Close the film">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className={`tf-stage${vertical ? " is-v" : ""}`}>
          {gl && !still ? (
            <Fallback fallback={flat}>
              <Suspense fallback={flat}>
                <Film3D beats={beats} beat={beat} clock={clock} vertical={vertical} />
              </Suspense>
            </Fallback>
          ) : (
            flat
          )}
          <VaultReadout beat={b} still={still} />
        </div>

        <div className="tf-cap" aria-live="polite">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={b.id}
              className="tf-cap-in"
              initial={still ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={still ? undefined : { opacity: 0, y: -6, transition: { duration: 0.15 } }}
              transition={{ duration: still ? 0 : 0.35, ease: [0.22, 1, 0.36, 1] }}
            >
              <h3 className="tf-caption">{b.caption}</h3>
              {b.tag && <p className="tf-tag">{b.tag}</p>}
              <ul className="tf-figs">
                {b.figs.map((f) => (
                  <li key={f.text} className={`tf-fig tone-${f.tone} num`}>
                    {f.text}
                  </li>
                ))}
              </ul>
              <p className="tf-links">
                {b.links.map((l) => (
                  <a key={l.label} href={explorerUrl("tx", l.hash)} target="_blank" rel="noreferrer" title={`Open ${l.hash} on Cardanoscan`}>
                    {l.label} <code>{l.hash.slice(0, 8)}</code> ↗
                  </a>
                ))}
              </p>
            </motion.div>
          </AnimatePresence>
        </div>

        <div className="tf-ctl">
          <button type="button" className="tf-btn" onClick={() => go(beat - 1)} disabled={beat === 0} aria-label="Previous beat">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M10.5 3.5 6 8l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" className="tf-btn tf-play" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              {playing ? <path d="M5 3v10M11 3v10" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /> : <path d="M4.5 2.8v10.4L13 8z" fill="currentColor" />}
            </svg>
          </button>
          <button type="button" className="tf-btn" onClick={() => go(beat + 1)} disabled={beat === n - 1} aria-label="Next beat">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M5.5 3.5 10 8l-4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="tf-prog" role="group" aria-label="Beats">
            <span className="tf-prog-fill" ref={bar} />
            {beats.map((x, i) => (
              <button
                key={x.id}
                type="button"
                className={`tf-tick${i === beat ? " is-on" : ""}${x.trade === 2 && beats[i - 1]?.trade === 1 ? " is-cut" : ""}`}
                style={{ left: `${(i / n) * 100}%`, width: `${100 / n}%` }}
                onClick={() => go(i)}
                aria-label={`Beat ${i + 1}: ${x.caption}`}
                aria-current={i === beat ? "step" : undefined}
                tabIndex={-1}
              />
            ))}
          </div>
          <span className="tf-count num">
            {beat + 1} / {n}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The 3D scene falls back to the 2D graphic if it throws (no WebGL context, a lost GPU). */
class Fallback extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The vault's holdings at the end of the beat, shown as soon as the beat starts. */
function VaultReadout({ beat, still }: { beat: Beat; still: boolean }) {
  const v: Value = beat.to;
  const fade = still ? false : { opacity: 0.35 };
  return (
    <dl className="tf-vault" aria-label="Vault holdings">
      <div>
        <dt>Vault ADA</dt>
        <motion.dd key={String(v.lovelace)} className="num tone-ada" initial={fade} animate={{ opacity: 1 }} transition={{ duration: 0.4 }}>
          {units(v.lovelace)}
        </motion.dd>
      </div>
      <div>
        <dt>Vault tUSD</dt>
        <motion.dd key={String(v.token)} className="num tone-usd" initial={fade} animate={{ opacity: 1 }} transition={{ duration: 0.4 }}>
          {units(v.token)}
        </motion.dd>
      </div>
    </dl>
  );
}

/* ---------- The 2D graphic: the WebGL fallback and the still frames ---------- */

type P = { x: number; y: number };
type Layout = { w: number; h: number; at: Record<Node | "gate" | "agent", P>; bar: { x: [number, number]; base: number; h: number; w: number } };

const WIDE: Layout = {
  w: 1000,
  h: 470,
  at: { vault: { x: 190, y: 250 }, gate: { x: 500, y: 250 }, agent: { x: 500, y: 70 }, sundae: { x: 810, y: 150 }, minswap: { x: 810, y: 350 }, book: { x: 810, y: 250 } },
  bar: { x: [150, 230], base: 400, h: 270, w: 52 },
};
const TALL: Layout = {
  w: 400,
  h: 660,
  at: { vault: { x: 200, y: 140 }, gate: { x: 200, y: 360 }, agent: { x: 62, y: 360 }, sundae: { x: 110, y: 570 }, minswap: { x: 290, y: 570 }, book: { x: 200, y: 570 } },
  bar: { x: [160, 240], base: 230, h: 170, w: 46 },
};

const bez = (a: P, c: P, b: P, s: number): P => ({ x: (1 - s) ** 2 * a.x + 2 * (1 - s) * s * c.x + s * s * b.x, y: (1 - s) ** 2 * a.y + 2 * (1 - s) * s * c.y + s * s * b.y });

function FilmSvg({ beats, beat, clock, vertical, still, playing }: { beats: Beat[]; beat: number; clock: Clock; vertical: boolean; still: boolean; playing: boolean }) {
  const t = useClockT(clock, playing && !still, beat);
  const L = vertical ? TALL : WIDE;
  const b = beats[beat]!;
  const max = useMemo(
    () => ({
      ada: beats.reduce((m, x) => (x.to.lovelace > m ? x.to.lovelace : m), 0n),
      usd: beats.reduce((m, x) => (x.to.token > m ? x.to.token : m), 0n),
    }),
    [beats],
  );
  const flowP = span(t, 0.08, 0.78);
  const level = (k: "lovelace" | "token") => {
    const f = Number(b.from[k]);
    const to = Number(b.to[k]);
    const m = Number(k === "lovelace" ? max.ada : max.usd) * 1.04;
    return (f + (to - f) * span(t, 0.02, 0.35)) / m;
  };
  const rising = b.to.lovelace > b.from.lovelace || b.to.token > b.from.token;
  const ctrl = (from: Node, to: Node, back: boolean): P => {
    const g = L.at.gate;
    const off = back ? 34 : -34;
    return vertical ? { x: g.x + off, y: g.y } : { x: g.x, y: g.y + off };
  };
  const gateLit = b.gate === "ok" ? 1 : b.gate === "check" ? span(t, 0.1, 0.5) : 0.25;
  const checkOn = b.gate === "ok" ? 1 : b.gate === "check" ? span(t, 0.45, 0.7) : 0;
  const at = L.at;

  return (
    <svg className="tf-svg" viewBox={`0 0 ${L.w} ${L.h}`} role="img" aria-label={`${b.caption}. ${b.figs.map((f) => f.text).join(", ")}.`}>
      <defs>
        <radialGradient id="tf-g-ada">
          <stop offset="0" stopColor="#e6fbff" />
          <stop offset="0.35" stopColor="#40d2ff" stopOpacity="0.9" />
          <stop offset="1" stopColor="#40d2ff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="tf-g-usd">
          <stop offset="0" stopColor="#eafff5" />
          <stop offset="0.35" stopColor="#5fdba4" stopOpacity="0.9" />
          <stop offset="1" stopColor="#5fdba4" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="tf-g-halo">
          <stop offset="0" stopColor="#6f9bff" stopOpacity="0.35" />
          <stop offset="1" stopColor="#6f9bff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="tf-g-amber">
          <stop offset="0" stopColor="#ffe3b0" />
          <stop offset="0.4" stopColor="#ffc46b" stopOpacity="0.9" />
          <stop offset="1" stopColor="#ffc46b" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="tf-bar-ada" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#1a6cff" />
          <stop offset="1" stopColor="#40d2ff" />
        </linearGradient>
        <linearGradient id="tf-bar-usd" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#14996a" />
          <stop offset="1" stopColor="#5fdba4" />
        </linearGradient>
        <filter id="tf-blur" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="10" />
        </filter>
      </defs>

      {/* Flow paths: faint guides while particles run, the whole stroke in a still frame. */}
      {b.flows.map((f, i) => {
        const back = f.to === "vault";
        const a = at[f.from];
        const z = at[f.to];
        const c = ctrl(f.from, f.to, back);
        return (
          <path
            key={`p${i}`}
            d={`M${a.x} ${a.y} Q${c.x} ${c.y} ${z.x} ${z.y}`}
            className={`tf-path tone-${f.asset}${still ? " is-still" : ""}`}
          />
        );
      })}

      {/* The script's gate. */}
      <g transform={`translate(${at.gate.x} ${at.gate.y})`}>
        <circle r="92" fill="url(#tf-g-halo)" style={{ opacity: gateLit }} />
        <circle r="54" className="tf-gate-glow" filter="url(#tf-blur)" style={{ opacity: gateLit }} />
        <circle r="54" className="tf-gate" style={{ opacity: 0.35 + 0.65 * gateLit }} />
        <circle r="44" className="tf-gate-in" style={{ opacity: 0.2 + 0.5 * gateLit }} />
        <path d="M-17 1 -5 13 19 -13" className="tf-check" style={{ opacity: checkOn, transform: `scale(${0.7 + 0.3 * checkOn})` }} />
        <text y="84" className="tf-lbl is-script">
          Vault script
        </text>
      </g>

      {/* The agent and its two proposed orders. */}
      <g transform={`translate(${at.agent.x} ${at.agent.y})`} style={{ opacity: b.agent ? 1 : 0.35 }}>
        <circle r="38" fill="url(#tf-g-amber)" style={{ opacity: b.agent ? 0.7 : 0.25 }} />
        <circle r="14" className="tf-agent" />
        <text y={vertical ? 46 : -28} className="tf-lbl is-agent">
          Agent
        </text>
      </g>
      {(b.id === "propose" || b.id === "check" || b.id === "take") &&
        [0, 1].map((k) => {
          const p = b.id === "propose" ? span(t, 0.15 + k * 0.1, 0.7 + k * 0.1) : 1;
          const g = at.gate;
          const from = at.agent;
          const end = vertical ? { x: g.x - 18 + k * 36, y: g.y } : { x: g.x - 18 + k * 36, y: g.y };
          const x = from.x + (end.x - from.x) * p;
          const y = from.y + (end.y - from.y) * p;
          const fade = b.id === "check" ? 1 - span(t, 0.7, 0.95) : b.id === "take" ? 1 - span(t, 0.05, 0.25) : 1;
          return <rect key={k} x={-10} y={-7} width={20} height={14} rx={3} className="tf-ticket" style={{ transform: `translate(${x}px, ${y}px)`, opacity: fade }} />;
        })}

      {/* The vault: two reservoirs at scale. */}
      <g>
        <ellipse cx={at.vault.x} cy={L.bar.base + 8} rx={vertical ? 90 : 100} ry="16" className="tf-vault-base" />
        {(["lovelace", "token"] as const).map((k, i) => {
          const x = L.bar.x[i]! - L.bar.w / 2 + (at.vault.x - (L.bar.x[0]! + L.bar.x[1]!) / 2);
          const lv = level(k);
          const glow = rising && b.id !== "vault" ? span(t, 0.2, 0.4) * (1 - span(t, 0.85, 1.0) * 0.4) : 0;
          return (
            <g key={k}>
              <rect x={x} y={L.bar.base - L.bar.h} width={L.bar.w} height={L.bar.h} rx="8" className="tf-tank" />
              <rect
                x={x}
                y={L.bar.base - L.bar.h}
                width={L.bar.w}
                height={L.bar.h}
                rx="8"
                fill={`url(#tf-bar-${i ? "usd" : "ada"})`}
                filter="url(#tf-blur)"
                style={{ transformOrigin: `0 ${L.bar.base}px`, transform: `scaleY(${lv})`, opacity: 0.55 }}
              />
              <rect
                x={x}
                y={L.bar.base - L.bar.h}
                width={L.bar.w}
                height={L.bar.h}
                rx="8"
                fill={`url(#tf-bar-${i ? "usd" : "ada"})`}
                style={{ transformOrigin: `0 ${L.bar.base}px`, transform: `scaleY(${lv})` }}
              />
              <rect
                x={x - 6}
                y={L.bar.base - L.bar.h * lv - 5}
                width={L.bar.w + 12}
                height="10"
                rx="5"
                className="tf-crest"
                style={{ opacity: glow }}
              />
              <text x={x + L.bar.w / 2} y={L.bar.base + 36} className={`tf-lbl tone-${i ? "usd" : "ada"}`}>
                {i ? "tUSD" : "ADA"}
              </text>
            </g>
          );
        })}
        <text x={at.vault.x} y={L.bar.base - L.bar.h - 16} className="tf-lbl is-vault">
          Vault
        </text>
      </g>

      {/* Venues: the two DEXes for trade 1, the order book for trade 2. */}
      <g style={{ opacity: b.venues === "dex" ? 1 : 0, transition: still ? "none" : "opacity 0.8s" }}>
        {(["sundae", "minswap"] as const).map((v) => {
          const active = b.flows.some((f) => f.from === v || f.to === v);
          return (
            <g key={v} transform={`translate(${at[v].x} ${at[v].y})`}>
              <circle r="56" fill="url(#tf-g-halo)" style={{ opacity: active ? 1 : 0.4 }} />
              <path d="M0 -30 26 -15 26 15 0 30 -26 15 -26 -15z" className="tf-venue" style={{ opacity: active ? 1 : 0.55 }} />
              <text y="52" className="tf-lbl">
                {v === "sundae" ? "SundaeSwap" : "Minswap V2"}
              </text>
            </g>
          );
        })}
      </g>
      <g transform={`translate(${at.book.x} ${at.book.y})`} style={{ opacity: b.venues === "book" ? 1 : 0, transition: still ? "none" : "opacity 0.8s" }}>
        <rect x="-78" y="-74" width="156" height="148" rx="12" className="tf-book" />
        {[-52, -30, 30, 52].map((y) => (
          <rect key={y} x="-60" y={y - 5} width="120" height="10" rx="3" className="tf-row" />
        ))}
        {(["A", "B"] as const).map((k, i) => {
          const cross = b.id === "book" ? span(t, 0.2, 0.7) : 1;
          const taken = b.id === "book" ? 0 : b.id === "take" ? span(t, 0.55, 0.85) : 1;
          const dx = (i ? 1 : -1) * 16 * (1 - cross);
          return (
            <g key={k} style={{ transform: `translate(${dx}px, ${i ? 9 : -9}px)`, opacity: 1 - taken * 0.8 }}>
              <rect x="-60" y="-8" width="120" height="16" rx="4" className={`tf-order is-${k.toLowerCase()}`} />
              <text x="0" y="4.5" className="tf-lbl tf-order-lbl">
                {k === "A" ? "A buys ADA" : "B sells ADA"}
              </text>
            </g>
          );
        })}
        <text y="98" className="tf-lbl">
          Order book
        </text>
      </g>

      {/* Value in flight. */}
      {!still &&
        b.flows.map((f, i) => {
          const back = f.to === "vault";
          const a = at[f.from];
          const z = at[f.to];
          const c = ctrl(f.from, f.to, back);
          const N = 16;
          return (
            <g key={`f${i}`}>
              {Array.from({ length: N }, (_, j) => {
                const s = flowP * 1.5 - (j / N) * 0.5;
                if (s <= 0 || s >= 1) return null;
                const p = bez(a, c, z, s);
                const fade = Math.min(1, s * 6, (1 - s) * 6);
                return (
                  <g key={j} style={{ transform: `translate(${p.x}px, ${p.y}px)`, opacity: fade }}>
                    <circle r="10" fill={`url(#tf-g-${f.asset})`} />
                    <circle r="2.4" fill="#fff" />
                  </g>
                );
              })}
            </g>
          );
        })}
    </svg>
  );
}
