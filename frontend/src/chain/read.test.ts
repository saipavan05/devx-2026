import { describe, expect, it } from "vitest";
import type { IFetcher } from "@meshsdk/core";
import { errorText, findHolding, forgetHoldings, loadVault, NO_STATE, withTimeout } from "./read";
import type { Deployment } from "../lib/deployment";

describe("errorText", () => {
  it("reads an Error's message", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
  });

  it("reads Mesh's JSON-string errors (parseHttpError)", () => {
    const thrown = JSON.stringify({ data: { message: "Too many requests" }, headers: {}, status: 429 });
    expect(errorText(thrown)).toBe("Provider rate limited (HTTP 429): Too many requests");
    expect(errorText(JSON.stringify({ code: "ERR_NETWORK", message: "Network Error" }))).toBe("Network Error");
  });

  it("never returns an empty or undefined text", () => {
    for (const e of [undefined, null, "", {}, { status: 500 }, 42]) {
      const t = errorText(e);
      expect(t).toBeTruthy();
      expect(t).not.toContain("undefined");
    }
    expect(errorText({ status: 500 })).toBe("Provider server error (HTTP 500)");
  });

  it("reads an HTTP client error by its response, not its whole config", () => {
    const thrown = { config: { transitional: { silentJSONParsing: true } }, response: { status: 429, data: "Exceeded Tier Limit" } };
    expect(errorText(thrown)).toBe("Provider rate limited (HTTP 429): Exceeded Tier Limit");
  });

  it("keeps a plain string", () => {
    expect(errorText("Not found")).toBe("Not found");
  });
});

describe("withTimeout", () => {
  it("rejects a read that hangs", async () => {
    await expect(withTimeout(new Promise(() => undefined), 10, "the vault")).rejects.toThrow(/No answer from the chain provider .* the vault/);
  });
  it("passes a fast answer through", async () => {
    await expect(withTimeout(Promise.resolve(7), 1000, "x")).resolves.toBe(7);
  });
});

describe("loadVault", () => {
  const d = { vaultAddress: "addr_vault", vaultPolicy: "aa", tokenPolicy: "tt", tokenName: "55", settingsPolicy: "ss", settingsTokenName: "00", venueAddresses: [] } as unknown as Deployment;

  it("says a read failed, never that the vault does not exist, when the provider returns nothing", async () => {
    // Mesh's providers swallow HTTP failures in fetchAddressUTxOs and return [].
    const p = { fetchAddressUTxOs: async () => [] } as unknown as IFetcher;
    await expect(loadVault(p, d)).rejects.toThrow(NO_STATE);
    expect(NO_STATE).not.toMatch(/not found|does not exist/i);
  });
});

describe("findHolding", () => {
  const utxo = (address: string, unit: string) => ({ input: { txHash: "t", outputIndex: 0 }, output: { address, amount: [{ unit, quantity: "1" }] } });

  it("looks the holder address up once, then reads that address only", async () => {
    forgetHoldings();
    const calls: string[] = [];
    const p = {
      fetchAssetAddresses: async () => (calls.push("assets"), [{ address: "addr_s", quantity: "1" }]),
      fetchAddressUTxOs: async (a: string) => (calls.push(a), [utxo(a, "u1")]),
    } as unknown as IFetcher;
    expect(await findHolding(p, "u1")).not.toBeNull();
    expect(await findHolding(p, "u1")).not.toBeNull();
    expect(calls).toEqual(["assets", "addr_s", "addr_s"]);
  });

  it("looks again when the asset has left the remembered address", async () => {
    forgetHoldings();
    let at = "addr_a";
    const calls: string[] = [];
    const p = {
      fetchAssetAddresses: async () => (calls.push("assets"), [{ address: at, quantity: "1" }]),
      fetchAddressUTxOs: async (a: string) => (calls.push(a), a === at ? [utxo(a, "u2")] : []),
    } as unknown as IFetcher;
    await findHolding(p, "u2");
    at = "addr_b";
    expect((await findHolding(p, "u2"))?.output.address).toBe("addr_b");
    expect(calls).toEqual(["assets", "addr_a", "addr_a", "assets", "addr_b"]);
  });
});
