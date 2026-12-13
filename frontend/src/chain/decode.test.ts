import { deserializeDatum, mConStr0, mConStr1, resolveDataHash, serializeAddressObj, serializeData } from "@meshsdk/core";
import { minswapRule, sundaeRule, vaultSettingsData, type VaultSettings } from "devx-2026-off-chain";
import { describe, expect, it } from "vitest";
import { decodeSettingsView, decodeVaultSettings, decodeVaultState } from "./decode";

// Vectors from off-chain/src/vault.test.ts (pinned to on-chain fixtures.ak).
const ADA = 1_000_000n;
const addr = (kind: number, hash: string) =>
  serializeAddressObj({ constructor: 0, fields: [{ constructor: kind, fields: [{ bytes: hash }] }, { constructor: 1, fields: [] }] } as never, 0);
const VAULT_HASH = "aa".repeat(28);
const VAULT_ADDRESS = addr(1, VAULT_HASH);
const TREASURY = addr(0, "44".repeat(28));
const TOKEN = { policy: "dd".repeat(28), name: "74555344" };
const LP = { policy: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b", name: "11".repeat(32) };
const SETTINGS_HASH = "36c2bbcc13ec4c44771ec09126890bf9530de1bf4bcffe280af91dc281013208";
const STATE_HEX =
  "d8799f1a0bebc20002d8799fd8799f1a0bebc2001a05f5e1001b000000012ffbd3001b00000002540be4001a000927c0ffff0000000000ff";

const settings: VaultSettings = {
  paused: false,
  agent: "22".repeat(28),
  venues: [
    { credential: { kind: "script", hash: "f1".repeat(28) }, venue: { kind: "minswapV2", rule: minswapRule(VAULT_HASH, VAULT_ADDRESS, LP), lpAsset: LP } },
    {
      credential: { kind: "script", hash: "f2".repeat(28) },
      venue: {
        kind: "sundae",
        rule: sundaeRule(VAULT_HASH, VAULT_ADDRESS, "00e9364343e08e20c13994e753b462def14bff956fd6b53245273ec5f8f0a887"),
        swapModule: "e6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989dae",
        otherConstraints: [["ab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6", { alternative: 0, fields: [] }]],
        poolNft: { policy: "f3".repeat(28), name: "706f6f6c" },
        priceNum: 41n,
        priceDen: 100n,
        feeBps: 50n,
      },
    },
  ],
  allowedAssets: [{ policy: TOKEN.policy, names: [TOKEN.name] }],
  minProfitLovelace: ADA,
  minProfitToken: ADA,
  maxLegLovelace: 100n * ADA,
  maxLegToken: 100n * ADA,
  maxBatcherFee: 2_500_000n,
  maxPriceDeviationBps: 300n,
  maxLegsPerWindow: 2n,
  maxWindowMs: 600_000n,
  withdrawWindowMs: 600_000n,
  periodMs: 86_400_000n,
  maxLossPerPeriod: 20n * ADA,
  depositCap: 10_000n * ADA,
  minDepositLovelace: 1_000n * ADA,
  mgmtFeeBps: 200n,
  feeRecipient: TREASURY,
};

describe("revision-3 decoding", () => {
  it("the test vector is the on-chain Settings datum", () => {
    expect(resolveDataHash(vaultSettingsData(settings))).toBe(SETTINGS_HASH);
  });
  it("reads the 19-field Settings vector", () => {
    const v = decodeVaultSettings(deserializeDatum(serializeData(vaultSettingsData(settings), "Mesh")));
    expect(v.maxPriceDeviationBps).toBe(300n);
    expect(v.maxLegsPerWindow).toBe(2n);
    expect(v.minDepositLovelace).toBe(1_000n * ADA);
    expect(v.maxLossPerPeriod).toBe(20n * ADA);
    expect(v.withdrawWindowMs).toBe(600_000n);
    expect(v.mgmtFeeBps).toBe(200n);
    expect(v.paused).toBe(false);
    expect(v.venues).toEqual(["f1".repeat(28), "f2".repeat(28)]);
    expect(v.allowedAssets).toEqual([{ policy: TOKEN.policy, names: [TOKEN.name] }]);
    expect(v.feeRecipient).toBe("44".repeat(28));
    expect("perfFeeBps" in v).toBe(false);
  });
  it("reads Settings with and without a pending proposal", () => {
    const cur = vaultSettingsData(settings);
    const next = vaultSettingsData({ ...settings, paused: true, maxLossPerPeriod: 5n * ADA });
    const some = decodeSettingsView(serializeData(mConStr0([cur, mConStr0([next]), mConStr0([1234n])]), "Mesh"));
    expect(some.pending?.settings.paused).toBe(true);
    expect(some.pending?.settings.maxLossPerPeriod).toBe(5n * ADA);
    expect(some.pending?.applyAfter).toBe(1234n);
    expect(decodeSettingsView(serializeData(mConStr0([cur, mConStr1([]), mConStr1([])]), "Mesh")).pending).toBeNull();
  });
  it("rejects a 17-field revision-2 Settings value", () => {
    const old = mConStr0([mConStr0([mConStr1([]), "cc".repeat(28), new Map(), new Map(), 1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 10n, 11n, 12n, mConStr0([])])]);
    expect(() => decodeVaultSettings(deserializeDatum(serializeData(old, "Mesh")))).toThrow();
  });
  it("reads the state vector with a window (vector_state_with_window)", () => {
    const s = decodeVaultState(STATE_HEX);
    expect(s.shares).toBe(200n * ADA);
    expect(s.pending).toBe(2n);
    expect(s.window).toEqual({ startLovelace: 200n * ADA, startToken: 100n * ADA, priceNum: 5_100n * ADA, priceDen: 10_000n * ADA, windowEnd: 600_000n });
    expect([s.periodEnd, s.periodLoss, s.haltedUntil, s.tradeAfter, s.lastFeeTime]).toEqual([0n, 0n, 0n, 0n, 0n]);
  });
  it("rejects a 7-field revision-1 state and a 9-field one", () => {
    expect(() => decodeVaultState(serializeData(mConStr0([1n, [], 2n, 3n, 4n, 5n, 6n]), "Mesh"))).toThrow();
    expect(() => decodeVaultState(serializeData(mConStr0([1n, 0n, mConStr1([]), 0n, 0n, 0n, 0n, 0n, 0n]), "Mesh"))).toThrow();
  });
});
