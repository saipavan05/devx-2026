// Small shared pieces: the verdict stamp, a transaction link with its block,
// the limits the deployment file recorded, and a fetched text file.
import { useEffect, useState, type ReactNode } from "react";
import type { VaultSettings } from "../chain/decode";
import { explorerUrl } from "../ui/format";
import { Icon } from "../ui/parts";

export function Stamp({ kind, children, big }: { kind: "ok" | "no"; children: ReactNode; big?: boolean }) {
  return <span className={`stamp stamp-${kind}${big ? " stamp-big" : ""}`}>{children}</span>;
}

/** A transaction hash, short, linked to Cardanoscan; the block when known. */
export function TxLink({ hash, block, label }: { hash: string; block?: number; label?: string }) {
  return (
    <a className="txl" href={explorerUrl("tx", hash)} target="_blank" rel="noreferrer" title={`Open ${hash} on Cardanoscan`}>
      <span className="txl-label">
        {label ?? "Transaction"} <Icon name="external" />
      </span>
      <span className="txl-meta">
        <code>{hash.slice(0, 8)}</code>
        {block !== undefined && <>, block {block.toLocaleString("en-US")}</>}
      </span>
    </a>
  );
}

/**
 * The limits the deployment applied to Settings, as deployments/preprod.json
 * records them. Shown only when the live Settings UTxO cannot be read, and
 * then labelled as the file's values.
 */
export type Limits = Omit<VaultSettings, "venues" | "allowedAssets" | "feeRecipient">;

const KEYS = [
  "minProfitLovelace",
  "minProfitToken",
  "maxLegLovelace",
  "maxLegToken",
  "maxBatcherFee",
  "maxPriceDeviationBps",
  "maxLegsPerWindow",
  "maxWindowMs",
  "withdrawWindowMs",
  "periodMs",
  "maxLossPerPeriod",
  "depositCap",
  "minDepositLovelace",
  "mgmtFeeBps",
] as const;

export function parseLimits(raw: unknown): Limits | null {
  const l = (raw as { limits?: Record<string, unknown> } | null)?.limits;
  if (!l || typeof l.agent !== "string" || typeof l.paused !== "boolean") return null;
  const out: Record<string, unknown> = { agent: l.agent, paused: l.paused };
  for (const k of KEYS) {
    const v = l[k];
    if (typeof v !== "string" || !/^\d+$/.test(v)) return null;
    out[k] = BigInt(v);
  }
  return out as Limits;
}

/** Fetch a served text file once; null while loading, "" when missing. */
export function useText(url: string): string | null {
  const [t, setT] = useState<string | null>(null);
  useEffect(() => {
    fetch(url)
      .then((r) => (r.ok ? r.text() : ""))
      .then(setT, () => setT(""));
  }, [url]);
  return t;
}
