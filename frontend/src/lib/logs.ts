/** One agent decision: one JSON object per line. */
export type LogEntry = { ts: string; decision: string; reason: string; tx?: string };

/** One rejected attack attempt, as written by the red-team script. */
export type RedTeamAttempt = {
  id: string;
  attack: string;
  /** Guardrail the attack tried to break. */
  guardrail: string;
  /** Why the script failed, e.g. the validator trace. */
  failingScript: string;
  reason: string;
  ts?: string;
};
export type RedTeamReport = { generatedAt?: string; attempts: RedTeamAttempt[] };

const isStr = (v: unknown): v is string => typeof v === "string";

/** Parse a JSON-lines file; bad lines are collected, not fatal. */
export function parseActivityLog(text: string): { entries: LogEntry[]; errors: string[] } {
  const entries: LogEntry[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === "") return;
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      if (!isStr(o.ts) || !isStr(o.decision) || !isStr(o.reason)) {
        throw new Error("needs ts, decision and reason as strings");
      }
      entries.push({ ts: o.ts, decision: o.decision, reason: o.reason, ...(isStr(o.tx) ? { tx: o.tx } : {}) });
    } catch (e) {
      errors.push(`line ${i + 1}: ${(e as Error).message}`);
    }
  });
  return { entries, errors };
}

/** Parse {generatedAt?, attempts: [...]}; throws on a wrong shape. */
export function parseRedTeam(text: string): RedTeamReport {
  const o = JSON.parse(text) as Record<string, unknown>;
  if (!Array.isArray(o.attempts)) throw new Error('expected an "attempts" array');
  const attempts = o.attempts.map((a, i) => {
    const r = (a ?? {}) as Record<string, unknown>;
    for (const k of ["id", "attack", "guardrail", "failingScript", "reason"]) {
      if (!isStr(r[k])) throw new Error(`attempt ${i + 1}: "${k}" must be a string`);
    }
    return {
      id: r.id as string,
      attack: r.attack as string,
      guardrail: r.guardrail as string,
      failingScript: r.failingScript as string,
      reason: r.reason as string,
      ...(isStr(r.ts) ? { ts: r.ts } : {}),
    };
  });
  return { ...(isStr(o.generatedAt) ? { generatedAt: o.generatedAt } : {}), attempts };
}
