import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fromKoios, parseBookOrders, parseMinswapPool, parseSundaePool, type KoiosUtxo } from "./parse.js";

const load = (name: string) =>
  (JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as KoiosUtxo[]).map(fromKoios);

describe("parsers on real preprod Koios JSON", () => {
  it("reads the Minswap pool reserves and fee, skipping spent entries without a datum", () => {
    const p = parseMinswapPool(load("minswap-pool-utxos.json"))!;
    expect(p.reserveAda).toBe(31_996_668n);
    expect(p.reserveUsd).toBe(14_071_295n);
    expect(p.feeAdaIn).toBe(100n);
    expect(p.feeUsdIn).toBe(100n);
    expect(p.ref.txHash.startsWith("6451c871")).toBe(true);
  });

  it("reads the Sundae pool reserves and applies the constant-sum curve", () => {
    const p = parseSundaePool(load("sundae-pool-utxos.json"))!;
    expect(p.reserveAda).toBe(32_000_000n);
    expect(p.reserveUsd).toBe(14_845_300n);
    expect([p.wAda, p.wUsd, p.feeNum, p.feeDen]).toEqual([53n, 100n, 5n, 1000n]);
  });

  it("returns null when the pool UTxO is absent", () => {
    expect(parseMinswapPool([])).toBeNull();
    expect(parseSundaePool(load("minswap-pool-utxos.json"))).toBeNull();
  });
});

describe("order_book parser (synthetic fixture)", () => {
  it("reads owner, prices and holdings", () => {
    const [a, b] = parseBookOrders(load("orders-synthetic.json"));
    expect(a).toMatchObject({ ownerKind: "key", askNum: 500_000n, askDen: 1_000_000n, bidNum: 400_000n, ada: 22_000_000n, usd: 0n });
    expect(b).toMatchObject({ bidNum: 600_000n, usd: 30_000_000n });
  });

  it("skips spent orders and other pairs", () => {
    const raw = load("orders-synthetic.json");
    raw[0]!.spent = true;
    raw[1]!.datum!.fields![2]!.fields![1]!.bytes = "00";
    expect(parseBookOrders(raw)).toEqual([]);
  });
});
