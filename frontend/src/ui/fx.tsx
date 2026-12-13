import { useEffect, useRef } from "react";

// Motion helpers. Each one does nothing when the reader asks for reduced
// motion, and none of them hides a figure that is already on screen: reveals
// apply only below the fold, and a counted figure starts from its final text.

const still = () => typeof window === "undefined" || !window.matchMedia || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What fades and rises in as it scrolls into view. */
const REVEAL = [
  ".block-head",
  ".atk-head",
  ".replay-head",
  ".rule-card",
  ".qa-grid > article",
  ".proof-figs > li",
  ".check-list > li",
  ".atk-tiles > li",
  ".pos-card",
].join(",");

/**
 * Staged reveals inside the element with this id. Elements below the fold wait (faded, 8 px down)
 * and come in once, staggered 80 ms, as soon as any part is in view; anything
 * in the first screen is left as it is. New elements are picked up as data lands.
 */
export function useReveal(id: string) {
  useEffect(() => {
    const host = document.getElementById(id);
    if (!host || still() || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        let i = 0;
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const el = e.target as HTMLElement;
          io.unobserve(el);
          const k = Math.min(i++, 6);
          el.style.setProperty("--fx-i", String(k));
          el.dataset.fx = "in";
          // Hand the element back to its own transitions once it has arrived.
          window.setTimeout(() => {
            delete el.dataset.fx;
            el.style.removeProperty("--fx-i");
          }, 800 + k * 80);
        }
      },
      { threshold: 0 },
    );
    const scan = () => {
      for (const el of host.querySelectorAll<HTMLElement>(REVEAL)) {
        if (el.dataset.fxSeen) continue;
        el.dataset.fxSeen = "1";
        if (el.getBoundingClientRect().top < window.innerHeight) continue;
        el.dataset.fx = "wait";
        io.observe(el);
      }
    };
    let raf = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(scan);
    });
    scan();
    mo.observe(host, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      io.disconnect();
      cancelAnimationFrame(raf);
      for (const el of host.querySelectorAll<HTMLElement>("[data-fx]")) delete el.dataset.fx;
    };
  }, [id]);
}

/** Cards that carry a faint cursor light. */
const SPOT = ".rule-card, .tile, .qa-grid > article, .results, .atk-tile, .check-list a, .pos-card";

/**
 * One pointer listener for the page: it moves a faint light under the cursor on
 * glass cards (two custom properties, paint only). Fine pointers only.
 */
export function usePointerFx() {
  useEffect(() => {
    if (still() || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let raf = 0;
    let last: PointerEvent | null = null;
    const frame = () => {
      raf = 0;
      const e = last;
      if (!e || !(e.target instanceof Element)) return;
      const card = e.target.closest<HTMLElement>(SPOT);
      if (!card) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - r.left}px`);
      card.style.setProperty("--my", `${e.clientY - r.top}px`);
    };
    const move = (e: PointerEvent) => {
      last = e;
      if (!raf) raf = requestAnimationFrame(frame);
    };
    document.addEventListener("pointermove", move, { passive: true });
    return () => {
      document.removeEventListener("pointermove", move);
      cancelAnimationFrame(raf);
    };
  }, []);
}

const NUM = /^(.*?)([+\-−±]?)(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d+))?(.*)$/s;

/**
 * A figure that counts up from zero the first time it is scrolled into view.
 * It renders its final text; the count rewrites the same text node for 1.4 s (ease-out)
 * and always ends on that text. Text with no number is shown as it is.
 */
export function Count({ v, className }: { v: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    const node = el?.firstChild;
    const m = NUM.exec(v);
    if (!el || !node || node.nodeType !== 3 || !m || still() || typeof IntersectionObserver === "undefined") return;
    const [, pre, sign, int, frac, post] = m;
    const dp = frac?.length ?? 0;
    const target = Number(int!.replace(/,/g, "") + (dp ? `.${frac}` : ""));
    if (!Number.isFinite(target) || target === 0) return;
    const fmt = (x: number) => `${pre}${sign}${x.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}${post}`;
    let raf = 0;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return;
        io.disconnect();
        // Hold the final width so the line around the figure does not move.
        el.style.minWidth = `${el.getBoundingClientRect().width}px`;
        const t0 = performance.now();
        const tick = (t: number) => {
          const p = Math.min(1, (t - t0) / 1400);
          node.nodeValue = p < 1 ? fmt(target * (1 - (1 - p) ** 4)) : v;
          if (p < 1) raf = requestAnimationFrame(tick);
          else el.style.removeProperty("min-width");
        };
        raf = requestAnimationFrame(tick);
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
      node.nodeValue = v;
      el.style.removeProperty("min-width");
    };
  }, [v]);
  return (
    <span ref={ref} className={`fx-count${className ? ` ${className}` : ""}`}>
      {v}
    </span>
  );
}
