// The replay's progress, readable without the words: one segment per step that
// fills over the step's time, an icon and a short label under each, and a
// sparkline of what the vault held at each step with the gains where it settled.
import type { CSSProperties } from "react";
import type { Value } from "../story/cycle";
import { signed } from "../ui/format";

export type CueIcon = "rest" | "out" | "in" | "check" | "swap";
export type Cue = { label: string; tone: "agent" | "script" | "gain"; icon: CueIcon };
/** The part of a step the track reads. */
export type TrackStep = { title: string; cue: Cue; core: Value; rest: boolean };

const ICON: Record<CueIcon, string> = {
  rest: "M6 2.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7",
  out: "M2 6h7M6.5 3.5 9 6 6.5 8.5",
  in: "M10 6H3M5.5 3.5 3 6l2.5 2.5",
  check: "M2.5 6.5 5 9l4.5-5.5",
  swap: "M2 4h8M8 2l2 2-2 2M10 8H2M4 6 2 8l2 2",
};

/** What the sparkline draws: each step's vault totals, in step order. */
export const series = (steps: TrackStep[]): Value[] => steps.map((s) => s.core);

/** At each step that ends at rest with more in the vault, the change since the last rest step; null elsewhere. */
export function gains(steps: TrackStep[]): (Value | null)[] {
  let base: Value | null = null;
  return steps.map((s) => {
    if (!s.rest) return null;
    const d = base && s.cue.tone === "gain" ? { lovelace: s.core.lovelace - base.lovelace, token: s.core.token - base.token } : null;
    base = s.core;
    return d;
  });
}

export function ReplayTrack({ steps, step, playing, ms, onStep }: { steps: TrackStep[]; step: number; playing: boolean; ms: number[]; onStep?: (i: number) => void }) {
  return (
    <div className="rtrack" role="group" aria-label="Replay steps">
      {steps.map((x, i) => {
        const state = i < step ? "done" : i === step ? (playing ? "run" : "full") : "todo";
        const body = (
          <>
            <span className="rseg-bar" key={`${step}-${playing}`} style={{ "--seg-ms": `${ms[i] ?? 5600}ms` } as CSSProperties}>
              <span className="rseg-fill" />
              <span className="rseg-head" />
            </span>
            <span className="rseg-lab">
              <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                <path d={ICON[x.cue.icon]} />
              </svg>
              {x.cue.label}
            </span>
          </>
        );
        const cls = `rseg rseg-${x.cue.tone} rseg-${state}`;
        return onStep ? (
          <button key={i} type="button" className={cls} aria-label={`Step ${i + 1}: ${x.title}`} aria-current={i === step ? "step" : undefined} onClick={() => onStep(i)}>
            {body}
          </button>
        ) : (
          <span key={i} className={cls} aria-current={i === step ? "step" : undefined}>
            {body}
          </span>
        );
      })}
    </div>
  );
}

const SW = 260;
const SH = 76;

export function Spark({ steps, step }: { steps: TrackStep[]; step: number }) {
  const v = series(steps);
  const g = gains(steps);
  const x = (i: number) => 14 + (i * (SW - 28)) / Math.max(1, v.length - 1);
  const scale = (xs: bigint[], top: number, bottom: number) => {
    const lo = xs.reduce((a, b) => (b < a ? b : a));
    const hi = xs.reduce((a, b) => (b > a ? b : a));
    return (n: bigint) => (hi === lo ? (top + bottom) / 2 : bottom - (Number(n - lo) / Number(hi - lo)) * (bottom - top));
  };
  const ya = scale(v.map((p) => p.lovelace), 22, 38);
  const yt = scale(v.map((p) => p.token), 48, 60);
  const line = (y: (n: bigint) => number, pick: (p: Value) => bigint) => v.map((p, i) => `${x(i).toFixed(1)},${y(pick(p)).toFixed(1)}`).join(" ");
  return (
    <figure className="rspark" aria-label="What the vault held at each step">
      <svg viewBox={`0 0 ${SW} ${SH}`} aria-hidden="true">
        <polyline points={line(ya, (p) => p.lovelace)} className="rspark-ada" pathLength={1} />
        <polyline points={line(yt, (p) => p.token)} className="rspark-tok" pathLength={1} />
        {v.map((p, i) => (
          <g key={i} className={i === step ? "is-on" : i < step ? "is-done" : undefined}>
            <circle cx={x(i)} cy={ya(p.lovelace)} r={2.6} className="rspark-dot" style={{ transformOrigin: `${x(i)}px ${ya(p.lovelace)}px` }} />
            <circle cx={x(i)} cy={yt(p.token)} r={2} className="rspark-dot rspark-dot-tok" style={{ transformOrigin: `${x(i)}px ${yt(p.token)}px` }} />
            {g[i] && g[i]!.lovelace !== 0n && (
              <text x={x(i)} y={ya(p.lovelace) - 7} textAnchor={i === v.length - 1 ? "end" : "middle"} className="rspark-gain">
                {`${signed(g[i]!.lovelace)} ADA`}
              </text>
            )}
            {g[i] && g[i]!.token !== 0n && (
              <text x={x(i)} y={yt(p.token) + 15} textAnchor={i === v.length - 1 ? "end" : "middle"} className="rspark-gain">
                {`${signed(g[i]!.token)} tUSD`}
              </text>
            )}
          </g>
        ))}
      </svg>
      <figcaption className="rspark-key">
        <span className="rspark-k-ada">ADA</span> <span className="rspark-k-tok">tUSD</span> in the vault
      </figcaption>
    </figure>
  );
}
