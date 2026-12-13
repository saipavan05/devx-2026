import { describe, expect, it } from "vitest";

import { MINSWAP_PREPROD, minswapOrderScript } from "./dex/minswap.js";
import { poolsFirst } from "./dex/pools.js";
import type { PoolRef } from "./handoff.js";
import { preprodProvider } from "./provider.js";

describe("preprod provider", () => {
  it("uses the Blockfrost-compatible port when both its URL and key are set", () => {
    expect(preprodProvider({ DEMETER_BLOCKFROST_URL: "https://example.invalid", DEMETER_BLOCKFROST_KEY: "k" }).kind).toBe("demeter");
  });

  it("falls back to Koios when either is blank", () => {
    expect(preprodProvider({ DEMETER_BLOCKFROST_URL: "https://example.invalid", DEMETER_BLOCKFROST_KEY: " " }).kind).toBe("koios");
    expect(preprodProvider({}).kind).toBe("koios");
  });
});

describe("preprod venues", () => {
  it("rebuilds Minswap's preprod order script from the vendored blueprint", () => {
    expect(minswapOrderScript().length).toBeGreaterThan(0);
    expect(MINSWAP_PREPROD.orderHash).toHaveLength(56);
  });

  it("puts the first leg's pool first", async () => {
    const ref = (n: number) => ({ utxo: { input: { txHash: String(n), outputIndex: 0 } } }) as unknown as PoolRef;
    const fetchers = { minswap: async () => ref(1), sundae: async () => ref(2) };
    expect((await poolsFirst(fetchers, "sundae")()).map((p) => p.utxo.input.txHash)).toEqual(["2", "1"]);
    expect((await poolsFirst(fetchers)()).map((p) => p.utxo.input.txHash)).toEqual(["1", "2"]);
  });
});
