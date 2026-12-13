import { describe, expect, it } from "vitest";
import { KoiosProvider } from "@meshsdk/core";
import { blockfrostProvider, failover, koiosProvider, PACING, proxyMissing, quotaHitAt, steady, tierLimit, transient } from "./provider";

describe("koios first, blockfrost as fallback", () => {
  type Inner = { _axiosInstance: { defaults: { baseURL: string; adapter: unknown; headers: Record<string, unknown> & { common: Record<string, string> } } } };
  const ok = (config: unknown, data: unknown) => Promise.resolve({ data, status: 200, statusText: "OK", headers: {}, config });
  const spent = (config: unknown) => Promise.reject(Object.assign(new Error("HTTP 429"), { config, response: { status: 429, headers: {}, data: "Exceeded Tier Limit" }, isAxiosError: true }));

  it("reads Koios through the page's proxy, with no key", () => {
    const inner = koiosProvider() as unknown as Inner;
    expect(inner._axiosInstance.defaults.baseURL).toContain("/koios/api/v1");
    const h = inner._axiosInstance.defaults.headers;
    expect(h.Authorization ?? h.common.Authorization).toBeUndefined();
  });
  it("reads Blockfrost through the page's proxy, with no key in the page", () => {
    const inner = blockfrostProvider() as unknown as Inner;
    expect(inner._axiosInstance.defaults.baseURL).toMatch(/\/blockfrost$/);
    expect(inner._axiosInstance.defaults.headers.common.project_id).toBeUndefined();
  });
  it("stays on Koios without a fallback", () => {
    const k = koiosProvider();
    expect(failover(k, null).provider).toBe(k);
  });
  it("switches to Blockfrost once Koios's free limit is spent, and resends the call", async () => {
    PACING.baseMs = 1;
    const k = koiosProvider();
    const b = blockfrostProvider();
    (k as unknown as Inner)._axiosInstance.defaults.adapter = spent;
    let bf = 0;
    (b as unknown as Inner)._axiosInstance.defaults.adapter = (config: unknown) => (bf++, ok(config, { slot: 42, hash: "h", epoch: 1, height: 9 }));
    const seen: string[] = [];
    const info = failover(k, b, (kind) => seen.push(kind));
    expect(info.kind).toBe("koios");
    await info.provider.fetchBlockInfo("h").catch(() => undefined);
    expect(info.kind).toBe("blockfrost");
    expect(seen).toEqual(["blockfrost"]);
    expect(bf).toBeGreaterThan(0);
  });
  it("does not switch on an ordinary refusal", async () => {
    const k = koiosProvider();
    const b = blockfrostProvider();
    (k as unknown as Inner)._axiosInstance.defaults.adapter = (config: unknown) => Promise.reject(Object.assign(new Error("HTTP 400"), { config, response: { status: 400, headers: {}, data: "bad" }, isAxiosError: true }));
    const info = failover(k, b);
    await expect(info.provider.fetchBlockInfo("h")).rejects.toBeDefined();
    expect(info.kind).toBe("koios");
  });
});

describe("provider pacing", () => {
  type Inner = { _axiosInstance: { defaults: { adapter: unknown }; get: (u: string) => Promise<{ status: number; data: unknown }> } };
  const answer = (config: unknown, status: number, data: unknown = {}) =>
    status === 200 ? Promise.resolve({ data: { ok: true }, status, statusText: "OK", headers: {}, config }) : Promise.reject(Object.assign(new Error(`HTTP ${status}`), { config, response: { status, headers: {}, data }, isAxiosError: true }));

  it("does not retry a used-up Koios tier, and holds further requests unsent", async () => {
    PACING.baseMs = 1;
    const p = { provider: koiosProvider() };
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
    const inner = koiosProvider() as unknown as Inner;
    let calls = 0;
    inner._axiosInstance.defaults.adapter = (config: unknown) => answer(config, ++calls <= 2 ? 429 : 200);
    const r = await inner._axiosInstance.get("tip");
    expect(r.status).toBe(200);
    expect(calls).toBe(3);
  });

  it("gives up after the retry budget and passes the error on", async () => {
    PACING.baseMs = 1;
    const inner = koiosProvider() as unknown as Inner;
    let calls = 0;
    inner._axiosInstance.defaults.adapter = (config: unknown) => (calls++, answer(config, 429));
    await expect(inner._axiosInstance.get("tip")).rejects.toThrow(/429/);
    expect(calls).toBe(PACING.retries + 1);
  });

  it("does not retry a request the server refused for good", async () => {
    PACING.baseMs = 1;
    const inner = koiosProvider() as unknown as Inner;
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
    const inner = koiosProvider() as unknown as Inner;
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
