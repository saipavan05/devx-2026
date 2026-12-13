import { describe, expect, it } from "vitest";
import { KoiosProvider } from "@meshsdk/core";
import { PACING, providerKind, proxyMissing, quotaHitAt, selectProvider, steady, tierLimit, transient } from "./provider";

describe("provider selection", () => {
  it("defaults to koios, with or without a key", () => {
    expect(selectProvider({}).kind).toBe("koios");
    expect(selectProvider({ PROVIDER: "koios", PROVIDER_KEY: "k" }).kind).toBe("koios");
  });
  it("sends no Authorization header to Koios without a key", () => {
    const inner = selectProvider({}).provider as unknown as { _axiosInstance: { defaults: { baseURL: string; headers: Record<string, unknown> & { common: Record<string, string> } } } };
    expect(inner._axiosInstance.defaults.baseURL).toContain("preprod.koios.rest");
    const h = inner._axiosInstance.defaults.headers;
    expect(h.Authorization ?? h.common.Authorization).toBeUndefined();
  });
  it("selects blockfrost with a key", () => {
    expect(selectProvider({ PROVIDER: "Blockfrost", PROVIDER_KEY: "preprodabc" }).kind).toBe("blockfrost");
  });
  it("accepts a custom Blockfrost base URL with the key as project id", () => {
    const r = selectProvider({ PROVIDER: "blockfrost", PROVIDER_KEY: "k", PROVIDER_URL: "https://cardano-preprod.blockfrost-m1.dmtr.host/" });
    expect(r.kind).toBe("blockfrost");
    const inner = r.provider as unknown as { _axiosInstance: { defaults: { baseURL: string; headers: { common: Record<string, string> } } } };
    expect(inner._axiosInstance.defaults.baseURL).toBe("https://cardano-preprod.blockfrost-m1.dmtr.host");
    expect(inner._axiosInstance.defaults.headers.common.project_id).toBe("k");
  });
  it("rejects blockfrost without a key and unknown names", () => {
    expect(() => selectProvider({ PROVIDER: "blockfrost" })).toThrow(/key/);
    expect(() => selectProvider({ PROVIDER: "blockfrost", PROVIDER_KEY: "k", PROVIDER_URL: "ftp://x" })).toThrow(/http/);
    expect(() => providerKind("maestro")).toThrow(/Unknown PROVIDER/);
  });
});

describe("provider pacing", () => {
  type Inner = { _axiosInstance: { defaults: { adapter: unknown }; get: (u: string) => Promise<{ status: number; data: unknown }> } };
  const answer = (config: unknown, status: number, data: unknown = {}) =>
    status === 200 ? Promise.resolve({ data: { ok: true }, status, statusText: "OK", headers: {}, config }) : Promise.reject(Object.assign(new Error(`HTTP ${status}`), { config, response: { status, headers: {}, data }, isAxiosError: true }));

  it("does not retry a used-up Koios tier, and holds further requests unsent", async () => {
    PACING.baseMs = 1;
    const p = selectProvider({});
    const inner = p.provider as unknown as Inner;
    let calls = 0;
    inner._axiosInstance.defaults.adapter = (config: unknown) => (calls++, answer(config, 429, "Exceeded Tier Limit, count was 5111"));
    await expect(inner._axiosInstance.get("tip")).rejects.toThrow(/429/);
    expect(calls).toBe(1);
    expect(quotaHitAt(p.provider)).not.toBeNull();
    await expect(inner._axiosInstance.get("tip")).rejects.toMatchObject({ response: { status: 429 } });
    expect(calls).toBe(1);
    expect(tierLimit({ response: { status: 429, data: { message: "Too many requests" } } })).toBe(false);
  });

  it("retries a throttled request with backoff, then succeeds", async () => {
    PACING.baseMs = 1;
    const inner = selectProvider({}).provider as unknown as Inner;
    let calls = 0;
    inner._axiosInstance.defaults.adapter = (config: unknown) => answer(config, ++calls <= 2 ? 429 : 200);
    const r = await inner._axiosInstance.get("tip");
    expect(r.status).toBe(200);
    expect(calls).toBe(3);
  });

  it("gives up after the retry budget and passes the error on", async () => {
    PACING.baseMs = 1;
    const inner = selectProvider({}).provider as unknown as Inner;
    let calls = 0;
    inner._axiosInstance.defaults.adapter = (config: unknown) => (calls++, answer(config, 429));
    await expect(inner._axiosInstance.get("tip")).rejects.toThrow(/429/);
    expect(calls).toBe(PACING.retries + 1);
  });

  it("does not retry a request the server refused for good", async () => {
    PACING.baseMs = 1;
    const inner = selectProvider({}).provider as unknown as Inner;
    let calls = 0;
    inner._axiosInstance.defaults.adapter = (config: unknown) => (calls++, answer(config, 400));
    await expect(inner._axiosInstance.get("tip")).rejects.toThrow(/400/);
    expect(calls).toBe(1);
    expect(transient({ response: { status: 400 } })).toBe(false);
    expect(transient({})).toBe(true);
  });

  it("notices a host without the /koios proxy (its index page comes back)", async () => {
    const p = steady(new KoiosProvider("http://localhost/koios/api/v1"), true);
    const inner = p as unknown as Inner;
    inner._axiosInstance.defaults.adapter = (config: unknown) => Promise.resolve({ data: "<!doctype html><html></html>", status: 200, statusText: "OK", headers: {}, config });
    await expect(inner._axiosInstance.get("tip")).rejects.toMatchObject({ response: { status: 404 } });
    expect(proxyMissing(p)).toBe(true);
  });

  it("keeps at most two requests in flight", async () => {
    const inner = selectProvider({}).provider as unknown as Inner;
    let now = 0;
    let peak = 0;
    inner._axiosInstance.defaults.adapter = async (config: unknown) => {
      peak = Math.max(peak, ++now);
      await new Promise((r) => setTimeout(r, 5));
      now--;
      return answer(config, 200);
    };
    await Promise.all(Array.from({ length: 6 }, () => inner._axiosInstance.get("tip")));
    expect(peak).toBe(PACING.maxInFlight);
  });
});
