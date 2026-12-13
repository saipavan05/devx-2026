// Moving parts: a number that tweens between chain reads, arc gauges with
// spring fills, and a width hook for charts drawn at real pixel size.
// Motion for React drives them; all of it stops under prefers-reduced-motion.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { animate, motion, useReducedMotion } from "motion/react";
import { fixed, toFloat, units } from "./format";

/** The spring the gauges and meters settle with; none under reduced motion. */
export function useSettle() {
  const reduce = useReducedMotion();
  return reduce ? { duration: 0 } : ({ type: "spring", stiffness: 70, damping: 18, mass: 1 } as const);
}

/**
 * A chain amount that tweens from its previous value when a read changes it,
 * then lands on the exact fixed-decimal text. It never counts up from zero on
 * first show. After the number-ticker pattern of Magic UI (MIT, magicui.design),
 * re-implemented without Tailwind.
 */
export function Ticker({ v, dp = 2, decimals = 6, className }: { v: bigint; dp?: number; decimals?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const prev = useRef(v);
  const reduce = useReducedMotion();
  const [dir, setDir] = useState<"up" | "down" | null>(null);
  const exact = units(v, dp, decimals);

  // The text is owned here, not by React, so a tween frame is never overwritten by a re-render.
  useLayoutEffect(() => {
    if (ref.current && prev.current === v) ref.current.textContent = exact;
  }, [exact, v]);

  useEffect(() => {
    const from = prev.current;
    prev.current = v;
    const el = ref.current;
    if (from === v || !el) return;
    setDir(v > from ? "up" : "down");
    const clear = setTimeout(() => setDir(null), 1400);
    if (reduce) {
      el.textContent = exact;
      return () => clearTimeout(clear);
    }
    const run = animate(toFloat(from, decimals), toFloat(v, decimals), {
      duration: 0.9,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (n) => (el.textContent = fixed(n, dp)),
      onComplete: () => (el.textContent = exact),
    });
    return () => {
      run.stop();
      clearTimeout(clear);
      el.textContent = exact;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v]);

  return <span ref={ref} className={`tick${dir ? ` tick-${dir}` : ""}${className ? ` ${className}` : ""}`} title={`${units(v, decimals, decimals)}`} />;
}

/**
 * The width of an element, following resizes; 0 until measured. A callback
 * ref, so an element that mounts after a loading state is still measured.
 */
export function useWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [el, setEl] = useState<T | null>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w];
}

// --- Arc gauge -----------------------------------------------------------------------

const SWEEP = 240;
const rad = (deg: number) => (deg * Math.PI) / 180;
const at = (c: number, r: number, deg: number) => [c + r * Math.sin(rad(deg)), c - r * Math.cos(rad(deg))] as const;

function arc(c: number, r: number, from = -SWEEP / 2, to = SWEEP / 2) {
  const [x0, y0] = at(c, r, from);
  const [x1, y1] = at(c, r, to);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export type Ring = { value: number; tone?: "live" | "bad" | "idle"; label: string };

/**
 * An instrument dial: one or two concentric arcs over a 240-degree sweep, ten
 * ticks, and the limit drawn in amber at the end of the sweep. The fill
 * settles on a spring when a read changes it. The value is always printed in
 * the middle too; the arc is never the only carrier.
 */
export function Gauge({ rings, size = 156, children, limitLabel }: { rings: Ring[]; size?: number; children?: ReactNode; limitLabel?: string }) {
  const settle = useSettle();
  const c = size / 2;
  const stroke = rings.length > 1 ? 8 : 10;
  const outer = c - 14;
  const ticks = Array.from({ length: 11 }, (_, i) => -SWEEP / 2 + (i * SWEEP) / 10);
  const [lx0, ly0] = at(c, outer + stroke / 2 + 1, SWEEP / 2);
  const [lx1, ly1] = at(c, outer - (rings.length - 1) * (stroke + 5) - stroke / 2 - 1, SWEEP / 2);
  return (
    <div className="gauge" style={{ width: size, height: size * 0.86 }} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, Math.max(0, rings[0]?.value ?? 0)) * 100)} aria-label={rings.map((r) => r.label).join("; ")}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true">
        {ticks.map((d, i) => {
          const [x0, y0] = at(c, outer + stroke / 2 + 3, d);
          const [x1, y1] = at(c, outer + stroke / 2 + (i % 5 === 0 ? 8 : 6), d);
          return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} className="gauge-tick" />;
        })}
        {rings.map((r, i) => {
          const radius = outer - i * (stroke + 5);
          const v = Math.min(1, Math.max(0, r.value));
          return (
            <g key={i}>
              <path d={arc(c, radius)} className="gauge-track" strokeWidth={stroke} />
              <motion.path
                d={arc(c, radius)}
                className={`gauge-fill gauge-${r.tone ?? "live"}`}
                strokeWidth={stroke}
                initial={false}
                animate={{ pathLength: v, opacity: v > 0 ? 1 : 0 }}
                transition={settle}
              />
            </g>
          );
        })}
        <line x1={lx0} y1={ly0} x2={lx1} y2={ly1} className="gauge-limit" />
      </svg>
      <div className="gauge-face">{children}</div>
      {limitLabel && <span className="gauge-limit-label">{limitLabel}</span>}
    </div>
  );
}
