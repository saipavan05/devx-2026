// Decision log: one JSON object per line.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Decision, Snapshot } from "./types.js";

export type LogEntry = {
  ts: string;
  snapshot: Record<string, unknown>;
  decision: Decision;
  reason: string;
  dryRun: boolean;
  txHash?: string;
  error?: string;
};

const toJson = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

export function summarise(s: Snapshot): Record<string, unknown> {
  return {
    now: s.now,
    vault: { ada: s.vault.ada, usd: s.vault.usd, pending: s.vault.pending, returned: s.vault.returned, windowEnd: s.vault.windowEnd },
    minswap: s.minswap && { reserveAda: s.minswap.reserveAda, reserveUsd: s.minswap.reserveUsd, fee: s.minswap.feeAdaIn },
    sundae: s.sundae && { reserveAda: s.sundae.reserveAda, reserveUsd: s.sundae.reserveUsd, price: `${s.sundae.wAda}/${s.sundae.wUsd}` },
    orders: s.orders.length,
  };
}

export function logLine(e: LogEntry): string {
  return toJson(e);
}

export function appendLog(path: string | undefined, e: LogEntry): void {
  const line = logLine(e);
  console.log(line);
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, line + "\n");
}
