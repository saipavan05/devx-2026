import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "../contract.js";
import { ATTACKS } from "./attacks.js";
import { redTeamDevnet, type RedTeamReport } from "./red-team.js";

// Runs only when a devnet is up (INDEXER_URL) and the blueprint is bundled.
for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim() || "http://localhost:10000";

(indexerUrl !== "" && hasBundledBlueprint() ? describe : describe.skip)("red-team script on a Yaci devnet", () => {
  it("every attack is refused and the report is valid JSON", async () => {
    const report = await redTeamDevnet(indexerUrl, adminUrl);
    expect(report.attempts.map((a) => a.id).sort()).toEqual(ATTACKS.map((a) => a.id).sort());

    const file = join(mkdtempSync(join(tmpdir(), "red-team-")), "red-team.json");
    writeFileSync(file, JSON.stringify(report));
    const back = JSON.parse(readFileSync(file, "utf8")) as RedTeamReport;
    expect(Date.parse(back.generatedAt)).not.toBeNaN();
    for (const a of back.attempts) {
      for (const k of ["id", "attack", "guardrail", "failingScript", "reason", "ts"] as const) expect(typeof a[k], `${a.id}.${k}`).toBe("string");
      expect(a.reason).not.toBe("");
    }
  }, 1_800_000);
});
