import { useEffect, useId, useMemo, useState, type PointerEvent } from "react";
import { motion } from "motion/react";
import type { Pool } from "devx-2026-off-chain";
import type { VaultSettings } from "../chain/decode";
import { bpsPct, units, when } from "../ui/format";
import { capX, legForAda, legPoint, niceTicks, pairedSides, poolsFromSnapshot, sampleSide, tickDp, VENUE_NAME, type CurvePoint, type Side, type VenueId } from "../ui/curves";
import { State } from "../ui/parts";
import { useSettle, useWidth } from "../ui/live";
import type { Pools } from "../ui/pools";
import { parseDecisions, type Decision, type DeploymentExtras } from "../ui/sources";

const LOG_URL = "/logs/agent-decisions.jsonl";
const N = 48;
const UNIT = 1_000_000;

/** The agent's latest Open that reached the chain, with the pools it logged, if the log is served. */
function useLastOpen(): Decision | null {
  const [d, setD] = useState<Decision | null>(null);
  useEffect(() => {
    fetch(LOG_URL)
      .then((r) => (r.ok && !(r.headers.get("content-type") ?? "").includes("html") ? r.text() : ""))
      .then((t) => {
        const opens = parseDecisions(t).entries.filter((e) => e.kind === "open" && !e.dryRun && e.tx && !e.error && e.legs.length > 0);
        setD(opens.at(-1) ?? null);
      })
      .catch(() => setD(null));
  }, []);
  return d;
}

type Mode = "now" | "last";
type Series = { side: Side; pool: Pool; pts: CurvePoint[]; cap: number | null };

type Props = { pools: Pools | null; settings: VaultSettings; extras: DeploymentExtras };

/**
 * The hero: what each venue's pool pays for a leg of each size, the band the
 * vault script allows around it, the cap on value in legs, and, for the last
 * window the agent opened, where its two limits sat.
 */
export function PriceMap({ pools, settings, extras }: Props) {
  const last = useLastOpen();
  const [mode, setMode] = useState<Mode>("now");
  const [box, width] = useWidth<HTMLDivElement>();
  const settle = useSettle();
  const uid = useId().replace(/:/g, "");
  const bps = Number(settings.maxPriceDeviationBps);

  const live: Partial<Record<VenueId, Pool>> = {};
  if (pools?.minswap?.ok) live.minswap = pools.minswap.value.pool;
  if (pools?.sundae?.ok) live.sundae = pools.sundae.value.pool;
  const liveCount = Object.keys(live).length;

  const lastPools = last ? poolsFromSnapshot(last.pools, extras.sundae?.feeBps ?? null) : {};
  const lastLegs = last ? last.legs.filter((l): l is typeof l & { venue: VenueId } => (l.venue === "minswap" || l.venue === "sundae") && !!lastPools[l.venue as VenueId]) : [];
  const canLast = lastLegs.length > 0;
  const view: Mode = mode === "last" && canLast ? "last" : "now";

  const poolMap = view === "last" ? lastPools : live;
  const sides: Side[] = view === "last" ? lastLegs.map((l) => ({ venue: l.venue, adaIn: l.adaIn })) : pairedSides(live);
  const legPts = view === "last" ? lastLegs.map((l) => ({ leg: l, p: legPoint(poolMap[l.venue]!, l) })).filter((x) => x.p) : [];

  // The x range covers both caps and any plotted leg, with room for labels.
  const caps = sides.map((s) => capX(poolMap[s.venue]!, s.adaIn, settings.maxLegLovelace, settings.maxLegToken));
  const xMax = Math.max(50, ...caps.map((c) => c ?? 0), ...legPts.map((l) => l.p!.x)) * 1.12;
  const series: Series[] = sides.map((side, i) => {
    const pool = poolMap[side.venue]!;
    return { side, pool, pts: sampleSide(pool, side.adaIn, xMax, bps, N), cap: caps[i] ?? null };
  });

  const ys = series.flatMap((s) => s.pts.flatMap((p) => [p.lo, p.hi])).concat(legPts.map((l) => l.p!.y));
  const yLo = Math.min(...ys);
  const yHi = Math.max(...ys);
  const pad = (yHi - yLo) * 0.1 || 0.01;
  const y0 = yLo - pad;
  const y1 = yHi + pad;

  // Selected leg size, in whole ADA.
  const firstLeg = legPts[0]?.p?.x;
  const [pick, setPick] = useState<number | null>(null);
  const size = Math.min(Math.floor(xMax), Math.max(1, Math.round(pick ?? firstLeg ?? Math.min(100, (caps[0] ?? 100) / 2))));
  useEffect(() => setPick(null), [view]);

  if (!pools && liveCount === 0) {
    return (
      <div className="map map-loading" aria-busy="true">
        <div className="skel skel-line" style={{ width: "34%" }} />
        <div className="skel skel-line" style={{ width: "62%" }} />
        <div className="skel skel-chart" />
        <p className="sr-only" role="status">
          Reading the venue pools from preprod
        </p>
      </div>
    );
  }
  if (series.length === 0) {
    const why = [pools?.minswap, pools?.sundae].flatMap((r) => (r && !r.ok ? [r.error] : []));
    return (
      <State kind="error" title="Neither venue's pool could be read">
        {why.length ? why.join(" ") : "The deployment file names no venue pools."} The price map draws once a pool is readable.
      </State>
    );
  }

  // Geometry at real pixel size, so labels stay legible on a phone.
  const W = Math.max(280, width);
  const narrow = W < 560;
  const H = narrow ? 260 : 360;
  const m = { l: narrow ? 44 : 52, r: narrow ? 12 : 20, t: 18, b: 34 };
  const X = (x: number) => m.l + (x / xMax) * (W - m.l - m.r);
  const Y = (y: number) => m.t + (1 - (y - y0) / (y1 - y0)) * (H - m.t - m.b);
  const line = (pts: { x: number; y: number }[]) => pts.map((p, i) => `${i ? "L" : "M"}${X(p.x).toFixed(1)} ${Y(p.y).toFixed(1)}`).join(" ");
  const ribbon = (pts: CurvePoint[]) =>
    line(pts.map((p) => ({ x: p.x, y: p.hi }))) +
    " " +
    pts
      .slice()
      .reverse()
      .map((p) => `L${X(p.x).toFixed(1)} ${Y(p.lo).toFixed(1)}`)
      .join(" ") +
    " Z";
  const yt = niceTicks(y0, y1, narrow ? 4 : 6);
  const ydp = tickDp(yt);
  const xt = niceTicks(0, xMax, narrow ? 3 : 6).filter((x) => x <= xMax);

  // The spread: where the sale curve sits above the purchase curve at the same size.
  const sell = series.find((s) => s.side.adaIn);
  const buy = series.find((s) => !s.side.adaIn);
  const interp = (pts: CurvePoint[], x: number) => {
    const j = pts.findIndex((p) => p.x >= x);
    if (j <= 0) return pts[j === 0 ? 0 : pts.length - 1]!.y;
    const a = pts[j - 1]!;
    const b = pts[j]!;
    return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
  };
  const spreadPath =
    sell && buy && sell.side.venue !== buy.side.venue
      ? line(sell.pts) + " " + sell.pts.slice().reverse().map((p) => `L${X(p.x).toFixed(1)} ${Y(interp(buy.pts, p.x)).toFixed(1)}`).join(" ") + " Z"
      : null;

  // Readout at the picked size, computed exactly from the pools.
  const read = series.map((s) => {
    const p = legForAda(s.pool, s.side.adaIn, BigInt(size * UNIT));
    if (!p) return { s, p: null };
    const b = bps / 10_000;
    return { s, p, lo: s.side.adaIn ? p.y * (1 - b) : p.y / (1 + b), hi: s.side.adaIn ? p.y * (1 + b) : p.y / (1 - b), over: s.cap !== null && size > s.cap };
  });
  const rs = read.find((r) => r.s.side.adaIn && r.p);
  const rb = read.find((r) => !r.s.side.adaIn && r.p);
  const spread = rs?.p && rb?.p && rs.s.side.venue !== rb.s.side.venue ? (rs.p.y / rb.p.y - 1) * 100 : null;

  const onPointer = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left - m.l) / (W - m.l - m.r)) * xMax;
    if (x > 0 && x <= xMax) setPick(Math.round(x));
  };

  const sideLabel = (s: Side) => `${VENUE_NAME[s.venue]}, ${s.adaIn ? "selling ADA" : "buying ADA"}`;
  const summary =
    `Price map, ${view === "last" ? `pools as the agent logged them at ${when(Date.parse(last!.ts))}` : "live pools"}. ` +
    read.map((r) => (r.p ? `${sideLabel(r.s.side)}: ${r.p.y.toFixed(4)} tUSD per ADA at ${size} ADA, band ${r.lo!.toFixed(4)} to ${r.hi!.toFixed(4)}.` : "")).join(" ");

  return (
    <section className="map" aria-labelledby="map-title">
      <header className="map-head">
        <div>
          <h2 id="map-title">Where the agent may place its legs</h2>
          <p className="map-sub">
            What each venue's pool pays for a leg of each size, the ±{bpsPct(settings.maxPriceDeviationBps)} band the vault script allows around it, and the cap on value in legs.
            Prices in tUSD per ADA.
          </p>
        </div>
        <div className="switch-seg" role="tablist" aria-label="Pools shown">
          {(["now", "last"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={view === k}
              disabled={k === "last" && !canLast}
              title={k === "last" && !canLast ? "No sent window in the agent's log" : undefined}
              onClick={() => setMode(k)}
            >
              {view === k && <motion.span layoutId={`map-mode-${uid}`} className="switch-seg-on" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
              <span className="switch-seg-text">{k === "now" ? "Pools now" : "Last window"}</span>
            </button>
          ))}
        </div>
      </header>

      <div className="map-body">
        <div className="map-plot" ref={box}>
          {width > 0 && (
            <svg width={W} height={H} className="map-svg" role="img" aria-label={summary} onPointerMove={onPointer} onPointerDown={onPointer}>
              <defs>
                <pattern id={`hatch-${uid}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <line x1="0" y1="0" x2="0" y2="6" className="map-hatch" />
                </pattern>
                {series.map((s, i) => (
                  <clipPath key={i} id={`cap-${uid}-${i}`}>
                    <motion.rect x={0} y={0} height={H} initial={false} animate={{ width: X(Math.min(s.cap ?? xMax, xMax)) }} transition={settle} />
                  </clipPath>
                ))}
                {series.map((s, i) => (
                  <clipPath key={`p${i}`} id={`past-${uid}-${i}`}>
                    <motion.rect y={0} height={H} width={W} initial={false} animate={{ x: X(Math.min(s.cap ?? xMax, xMax)) }} transition={settle} />
                  </clipPath>
                ))}
              </defs>

              {yt.map((y) => (
                <g key={`y${y}`}>
                  <line x1={m.l} x2={W - m.r} y1={Y(y)} y2={Y(y)} className="map-grid" />
                  <text x={m.l - 8} y={Y(y)} dy="0.32em" textAnchor="end" className="map-tick">
                    {y.toFixed(ydp)}
                  </text>
                </g>
              ))}
              {xt.map((x) => (
                <text key={`x${x}`} x={X(x)} y={H - m.b + 18} textAnchor={x === 0 ? "start" : "middle"} className="map-tick">
                  {x}
                  {x === xt.at(-1) ? " ADA" : ""}
                </text>
              ))}
              <line x1={m.l} x2={W - m.r} y1={H - m.b} y2={H - m.b} className="map-axis" />

              {spreadPath && <motion.path initial={false} animate={{ d: spreadPath }} transition={settle} fill={`url(#hatch-${uid})`} className="map-spread" />}

              {series.map((s, i) => (
                <g key={`${s.side.venue}-${s.side.adaIn}`}>
                  {/* Beyond the cap: the pool's curve continues, faded; the band stops. */}
                  <motion.path initial={false} animate={{ d: line(s.pts) }} transition={settle} className="map-curve map-curve-past" clipPath={`url(#past-${uid}-${i})`} />
                  <g clipPath={`url(#cap-${uid}-${i})`}>
                    <motion.path initial={false} animate={{ d: ribbon(s.pts) }} transition={settle} className="map-band" />
                    <motion.path initial={false} animate={{ d: line(s.pts.map((p) => ({ x: p.x, y: p.hi }))) }} transition={settle} className="map-edge" />
                    <motion.path initial={false} animate={{ d: line(s.pts.map((p) => ({ x: p.x, y: p.lo }))) }} transition={settle} className="map-edge" />
                    <motion.path initial={false} animate={{ d: line(s.pts) }} transition={settle} className="map-curve" />
                  </g>
                  {s.cap !== null && s.cap <= xMax && (
                    <CapMark
                      x={X(s.cap)}
                      yTop={Y(interp(s.pts, s.cap) * (1 + (bps / 10_000) * 1.25))}
                      yBot={Y(interp(s.pts, s.cap) * (1 - (bps / 10_000) * 1.25))}
                      label={s.side.adaIn ? "ADA cap" : "tUSD cap"}
                      below={!s.side.adaIn || narrow}
                      flip={X(s.cap) > W - m.r - 64}
                    />
                  )}
                </g>
              ))}

              {/* Direct labels, placed at the left end of each curve. */}
              {series.map((s) => {
                const p = s.pts[Math.min(3, s.pts.length - 1)]!;
                const above = s.side.adaIn ? sell === s || !buy : false;
                return (
                  <text key={`l-${s.side.venue}-${s.side.adaIn}`} x={X(p.x)} y={Y(above ? p.hi : p.lo)} dy={above ? -8 : 16} className="map-label">
                    {VENUE_NAME[s.side.venue]} <tspan className="map-label-sub">{s.side.adaIn ? "pays, you sell ADA" : "asks, you buy ADA"}</tspan>
                  </text>
                );
              })}

              {legPts.map(({ leg, p }, i) => (
                <g key={`leg${i}`} className="map-leg">
                  <line x1={X(p!.x)} x2={X(p!.x)} y1={Y(p!.y)} y2={Y(p!.poolY)} className="map-leg-gap" />
                  <motion.path
                    initial={{ scale: 0, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ ...settle, delay: 0.25 + i * 0.08 }}
                    d="M0 -7 L7 0 L0 7 L-7 0 Z"
                    style={{ x: X(p!.x), y: Y(p!.y) }}
                    className="map-leg-mark"
                  />
                  <text x={X(p!.x) - 12} y={Y(p!.y)} dy="0.32em" textAnchor="end" className="map-leg-text">
                    {leg.adaIn ? "sell" : "buy"} limit {p!.y.toFixed(4)}
                  </text>
                </g>
              ))}

              {/* The picked size */}
              <line x1={X(size)} x2={X(size)} y1={m.t} y2={H - m.b} className="map-cross" />
              {read.map((r, i) => r.p && <circle key={`c${i}`} cx={X(r.p.x)} cy={Y(r.p.y)} r={4} className="map-dot" />)}
            </svg>
          )}
        </div>

        <aside className="map-read" aria-label="Readout at the chosen leg size">
          <label className="map-size" htmlFor={`size-${uid}`}>
            <span>Leg size</span>
            <span className="fig">
              {size} <span className="unit">ADA</span>
            </span>
          </label>
          <input
            id={`size-${uid}`}
            type="range"
            min={1}
            max={Math.floor(xMax)}
            step={1}
            value={size}
            onChange={(e) => setPick(Number(e.target.value))}
            aria-valuetext={`${size} ADA`}
            className="range"
          />
          <dl className="map-rows">
            {read.map((r) =>
              r.p ? (
                <div key={`${r.s.side.venue}-${r.s.side.adaIn}`} className={r.over ? "is-over" : ""}>
                  <dt>
                    {VENUE_NAME[r.s.side.venue]} <span className="muted">{r.s.side.adaIn ? "pays" : "asks"}</span>
                  </dt>
                  <dd className="fig">{r.p.y.toFixed(4)}</dd>
                  <dd className="map-band-txt">
                    band <span className="num limit">{r.lo!.toFixed(4)}</span> to <span className="num limit">{r.hi!.toFixed(4)}</span>
                    {r.over && <span className="bad"> over the cap</span>}
                  </dd>
                </div>
              ) : null,
            )}
          </dl>
          {spread !== null && (
            <p className="map-spread-txt">
              At this size {VENUE_NAME[rs!.s.side.venue]} pays{" "}
              <span className={`num ${spread >= 0 ? "live" : ""}`}>{Math.abs(spread).toFixed(2)}%</span> {spread >= 0 ? "more" : "less"}{" "}
              per ADA than {VENUE_NAME[rb!.s.side.venue]} asks, before batcher fees.
            </p>
          )}
          {view === "last" && last && (
            <div className="map-legs">
              <p className="map-legs-head">
                Sent {when(Date.parse(last.ts))}, from the agent's log; pools as it logged them. Band and caps: the Settings in force now.
              </p>
              <ul>
                {legPts.map(({ leg, p }, i) => (
                  <li key={i}>
                    <span>
                      {VENUE_NAME[leg.venue]} {leg.adaIn ? "sells" : "buys"} <span className="num">{units(leg.adaIn ? leg.offer : leg.minReceive, 2)}</span> ADA
                    </span>
                    <span className="num">
                      {p!.gapPct >= 0 ? "+" : "−"}
                      {Math.abs(p!.gapPct).toFixed(2)}%
                    </span>
                  </li>
                ))}
              </ul>
              <p className="map-legs-foot">Each limit's distance from what its pool paid for that size; the band allows ±{bpsPct(settings.maxPriceDeviationBps)}.</p>
            </div>
          )}
          {view === "now" && liveCount < 2 && <p className="map-legs-head">Only one venue's pool could be read; both of its sides are shown.</p>}
        </aside>
      </div>
      <ul className="map-key" aria-hidden="true">
        <li>
          <span className="key-curve" /> pool price for the leg size
        </li>
        <li>
          <span className="key-band" /> band the script allows
        </li>
        <li>
          <span className="key-edge" /> band edge and cap
        </li>
        {spreadPath && (
          <li>
            <span className="key-spread" /> spread between the venues
          </li>
        )}
        {legPts.length > 0 && (
          <li>
            <span className="key-leg" /> a sent leg's limit
          </li>
        )}
      </ul>
    </section>
  );
}

function CapMark({ x, yTop, yBot, label, below, flip }: { x: number; yTop: number; yBot: number; label: string; below: boolean; flip: boolean }) {
  return (
    <g className="map-cap">
      <line x1={x} x2={x} y1={yTop} y2={yBot} />
      <line x1={x - 4} x2={x + 4} y1={yTop} y2={yTop} />
      <line x1={x - 4} x2={x + 4} y1={yBot} y2={yBot} />
      <text x={flip ? x - 6 : x + 6} y={below ? yBot + 4 : yTop - 4} dy={below ? "0.7em" : 0} textAnchor={flip ? "end" : "start"}>
        {label}
      </text>
    </g>
  );
}
