import { describe, expect, it } from "vitest";
import { deploymentFromEnv, loadDeployment, parseDeployment, parseDeploymentText, transactBlocker } from "./deployment";

const good = {
  vaultAddress: "addr_test1v",
  vaultPolicy: "aa",
  settingsPolicy: "bb",
  settingsTokenName: "cc",
  tokenPolicy: "dd",
  tokenName: "74555344",
};
const reply = (body: unknown, type = "application/json", ok = true) =>
  (async () => new Response(JSON.stringify(body), { status: ok ? 200 : 404, headers: { "content-type": type } })) as typeof fetch;

describe("deployment info", () => {
  it("parses a complete file and defaults venues", () => {
    expect(parseDeployment(good)?.venueAddresses).toEqual([]);
  });
  it("rejects incomplete input", () => {
    expect(parseDeployment({ ...good, vaultPolicy: "" })).toBeNull();
    expect(parseDeployment(null)).toBeNull();
  });
  it("loads from the file first", async () => {
    expect((await loadDeployment({}, reply(good)))?.vaultPolicy).toBe("aa");
  });
  it("falls back to env when the file is missing or is an HTML fallback page", async () => {
    const env = {
      VITE_VAULT_ADDRESS: "a", VITE_VAULT_POLICY: "b", VITE_SETTINGS_POLICY: "c",
      VITE_SETTINGS_TOKEN_NAME: "d", VITE_TOKEN_POLICY: "e", VITE_TOKEN_NAME: "f",
    };
    expect((await loadDeployment(env, reply({}, "application/json", false)))?.vaultAddress).toBe("a");
    expect((await loadDeployment(env, reply(good, "text/html")))?.vaultAddress).toBe("a");
    expect(deploymentFromEnv(env)?.tokenName).toBe("f");
  });
  it("returns null (not deployed yet) with nothing configured, even if fetch throws", async () => {
    const boom = (async () => { throw new Error("offline"); }) as typeof fetch;
    expect(await loadDeployment({}, boom)).toBeNull();
  });
  it("keeps vault, settings and script refs when given, and rejects malformed ones", () => {
    const seed = { txHash: "ab".repeat(32), outputIndex: 1 };
    const vault = { settingsPolicy: "bb", settingsName: "cc", tokenPolicy: "dd", tokenName: "74555344", seed };
    const settings = { seedUtxo: seed, authKeyHash: "ee", applyDelay: 1000 };
    const scriptRefs = { vault: seed, orderBook: { ...seed, outputIndex: 2 } };
    const d = parseDeployment({ ...good, vault, settings, scriptRefs });
    expect(d?.vault?.seed).toEqual(seed);
    expect(d?.settings?.applyDelay).toBe(1000);
    expect(d?.scriptRefs?.orderBook.outputIndex).toBe(2);
    expect(transactBlocker(d)).toBeNull();
    const bad = parseDeployment({ ...good, vault: { ...vault, seed: {} }, settings: { authKeyHash: "x" } });
    expect(bad?.vault).toBeUndefined();
    expect(bad?.settings).toBeUndefined();
  });
  it("explains why buttons stay disabled without a deployment or parameters", () => {
    expect(transactBlocker(null)).toMatch(/No deployment/);
    expect(transactBlocker(parseDeployment(good))).toMatch(/no vault and settings/);
  });
  it("parses file text and refuses junk", () => {
    expect(parseDeploymentText(JSON.stringify(good))?.tokenName).toBe("74555344");
    expect(parseDeploymentText("not json")).toBeNull();
  });
  it("loads from a given URL", async () => {
    let asked = "";
    const f = (async (u: string) => ((asked = u), new Response(JSON.stringify(good), { headers: { "content-type": "application/json" } }))) as unknown as typeof fetch;
    expect((await loadDeployment({}, f, "https://x.test/preprod.json"))?.vaultPolicy).toBe("aa");
    expect(asked).toBe("https://x.test/preprod.json");
  });
});
