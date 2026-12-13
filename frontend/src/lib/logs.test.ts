import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseActivityLog, parseRedTeam } from "./logs";

describe("activity log", () => {
  it("parses the synthetic fixture", () => {
    const r = parseActivityLog(readFileSync(new URL("./fixtures/agent-log.synthetic.jsonl", import.meta.url), "utf8"));
    expect(r.errors).toEqual([]);
    expect(r.entries).toHaveLength(3);
    expect(r.entries[0]!.tx).toBeUndefined();
    expect(r.entries[1]!.tx).toMatch(/^1111/);
  });
  it("collects bad lines without dropping good ones", () => {
    const r = parseActivityLog('{"ts":"t","decision":"d","reason":"r"}\nnot json\n{"ts":1}\n\n');
    expect(r.entries).toHaveLength(1);
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toMatch(/^line 2/);
  });
});

describe("red-team report", () => {
  it("parses the synthetic fixture", () => {
    const r = parseRedTeam(readFileSync(new URL("./fixtures/red-team.synthetic.json", import.meta.url), "utf8"));
    expect(r.attempts).toHaveLength(3);
    expect(r.generatedAt).toBeDefined();
  });
  it("rejects wrong shapes", () => {
    expect(() => parseRedTeam("{}")).toThrow(/attempts/);
    expect(() => parseRedTeam('{"attempts":[{"id":"x"}]}')).toThrow(/attempt 1/);
  });
});
