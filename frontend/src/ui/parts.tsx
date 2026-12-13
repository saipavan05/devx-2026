import { useState, type ReactNode } from "react";
import { explorerUrl, middle, units, type HashKind, type Tone } from "./format";

/** An amount in base units with its unit; fixed decimals. */
export function Amount({ v, unit, dp = 2, className }: { v: bigint; unit: "ADA" | "tUSD"; dp?: number; className?: string }) {
  return (
    <span className={`amt ${className ?? ""}`} title={`${units(v, 6)} ${unit}`}>
      {units(v, dp)}
      <span className="unit"> {unit}</span>
    </span>
  );
}

/** A hash or address: truncated in the middle, with copy and an explorer link. */
export function Hash({ value, kind, head, tail, label }: { value: string; kind: HashKind | null; head?: number; tail?: number; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  return (
    <span className="hash">
      <code title={value}>{middle(value, head, tail)}</code>
      <button type="button" className="icon-btn" onClick={copy} aria-label={`Copy ${label ?? kind ?? "value"}`} title={copied ? "Copied" : "Copy"}>
        {copied ? <Icon name="check" /> : <Icon name="copy" />}
      </button>
      {kind && <a className="icon-btn" href={explorerUrl(kind, value)} target="_blank" rel="noreferrer" aria-label={`Open ${label ?? kind} on Cardanoscan`} title="Open on Cardanoscan">
        <Icon name="external" />
      </a>}
    </span>
  );
}

const PATHS = {
  copy: "M5.5 5.5V3.25c0-.97.78-1.75 1.75-1.75h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75H10.5M3.25 5.5h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75h-5.5c-.97 0-1.75-.78-1.75-1.75v-5.5c0-.97.78-1.75 1.75-1.75Z",
  check: "M3 8.5 6.5 12 13 4.5",
  external: "M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3c0 .83-.67 1.5-1.5 1.5h-7c-.83 0-1.5-.67-1.5-1.5v-7c0-.83.67-1.5 1.5-1.5h3",
  refresh: "M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3",
  chevron: "M4 6l4 4 4-4",
  wallet: "M2.5 4.5h10c.55 0 1 .45 1 1v6.5c0 .55-.45 1-1 1h-10c-.55 0-1-.45-1-1V4c0-.83.67-1.5 1.5-1.5h8M11 8.75h.01",
  upload: "M8 10.5V2.5M4.75 5.75 8 2.5l3.25 3.25M2.5 10.5v2c0 .55.45 1 1 1h9c.55 0 1-.45 1-1v-2",
} as const;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** A status lamp; `live` adds the slow pulse (none under reduced motion). */
export const Lamp = ({ tone, live }: { tone: Tone | "ok" | "off" | "bad"; live?: boolean }) => (
  <span className={`lamp lamp-${tone}${live ? " lamp-live" : ""}`} aria-hidden="true" />
);

/** A designed empty, loading or error state. */
export function State({ kind, title, children }: { kind: "empty" | "loading" | "error"; title: string; children?: ReactNode }) {
  return (
    <div className={`state state-${kind}`} role={kind === "error" ? "alert" : "status"}>
      {kind === "loading" ? <span className="spinner" aria-hidden="true" /> : <span className={`state-mark state-mark-${kind}`} aria-hidden="true" />}
      <div>
        <p className="state-title">{title}</p>
        {children && <div className="state-body">{children}</div>}
      </div>
    </div>
  );
}

/** A label and its value, as one row of a definition list. */
export const Row = ({ k, children, note }: { k: ReactNode; children: ReactNode; note?: ReactNode }) => (
  <div className="row">
    <dt>{k}</dt>
    <dd>
      {children}
      {note && <span className="row-note">{note}</span>}
    </dd>
  </div>
);

/** Plain text with its numbers set in the mono face. */
export function Nums({ text }: { text: string }) {
  const parts = text.split(/((?:[±+\-−]\s?)?\d[\d,]*(?:\.\d+)?%?)/);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className="num">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </>
  );
}

/**
 * A shimmer placeholder in the shape of the vault page, for the first chain
 * read. After Magic UI's shimmer pattern (MIT, magicui.design), in plain CSS.
 */
export function Skeleton({ title }: { title: string }) {
  return (
    <div className="skeleton" role="status" aria-busy="true">
      <p className="skeleton-title">
        <span className="spinner spinner-sm" aria-hidden="true" /> {title}
      </p>
      <div className="skeleton-hero">
        <div>
          <div className="skel skel-line" style={{ width: "28%" }} />
          <div className="skel skel-big" style={{ width: "62%" }} />
          <div className="skel skel-line" style={{ width: "40%" }} />
        </div>
        <div className="skel skel-card" />
      </div>
      <div className="skel skel-chart" />
    </div>
  );
}
