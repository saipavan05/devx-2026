import { describe, expect, it } from "vitest";
import { deserializeDatum, resolveDataHash, serializeAddressObj, serializeData } from "@meshsdk/core";

import { hasBundledBlueprint } from "./contract.js";
import {
  closeBooks,
  decodeSettingsLimits,
  decodeVaultState,
  depositShares,
  feeShares,
  floorDiv,
  growth,
  INITIAL_STATE,
  type LegTerms,
  minswapLegDatum,
  minswapLegTerms,
  minswapRule,
  openBook,
  periodEnd,
  RETURN_DATUM,
  RETURN_DATUM_HASH,
  sundaeLegDatum,
  sundaeLegTerms,
  sundaeRule,
  type VaultSettings,
  vaultScripts,
  vaultSettingsData,
  type VaultState,
  vaultStateData,
  windowResult,
  withdrawAmounts,
  YEAR_MS,
} from "./vault.js";

// Vectors and cases pinned in ../on-chain (lib/handoff/fixtures.ak and the
// tests in validators/vault.ak), so the encoders and mirrors stay byte for
// byte and unit for unit with the validator.

const ZERO_TX = "00".repeat(32);
const ADA = 1_000_000n;
const DAY = 86_400_000n;
const VAULT_HASH = "aa".repeat(28);
const TOKEN = { policy: "dd".repeat(28), name: "74555344" };
const LP = { policy: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b", name: "11".repeat(32) };
const SUNDAE_CONFIG = "00e9364343e08e20c13994e753b462def14bff956fd6b53245273ec5f8f0a887";
const SWAP_MODULE = "e6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989dae";
const FAIRNESS: [string, { alternative: number; fields: [] }][] = [
  ["ab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6", { alternative: 0, fields: [] }],
];
const VAULT_ADDRESS: string = serializeAddressObj(
  { constructor: 0, fields: [{ constructor: 1, fields: [{ bytes: VAULT_HASH }] }, { constructor: 1, fields: [] }] } as never,
  0,
);
const cbor = (d: Parameters<typeof serializeData>[0]) => serializeData(d, "Mesh");

// fixtures: leg M (Minswap) 20 ADA for at least 10 tUSD, fee 2 ADA, expiry
// 600 000 with a 0.3 ADA tip; leg S (Sundae) 10 tUSD for at least 24 ADA,
// budget 1 ADA.
const legM = {
  lpAsset: LP,
  adaIn: true,
  amount: 20n * ADA,
  minimumReceive: 10n * ADA,
  batcherFee: 2n * ADA,
  expiry: 600_000n,
  maxTip: 300_000n,
  killable: false,
};
const legS = {
  offer: TOKEN,
  amount: 10n * ADA,
  receive: { policy: "", name: "" },
  minimumReceive: 24n * ADA,
  budget: ADA,
  config: SUNDAE_CONFIG,
  swapModule: SWAP_MODULE,
  otherConstraints: FAIRNESS,
};

/** `open_books()`: 200 ADA of shares, two legs out, the fixtures' window. */
const openState: VaultState = {
  ...INITIAL_STATE,
  shares: 200n * ADA,
  pending: 2n,
  window: { startLovelace: 200n * ADA, startToken: 100n * ADA, priceNum: 20n * ADA, priceDen: 44n * ADA, windowEnd: 600_000n },
};
const limits = { periodMs: DAY, maxLossPerPeriod: 20n * ADA, withdrawWindowMs: 600_000n };
const closed = (s: VaultState, pe: bigint, pl: bigint, halted: bigint, after: bigint): VaultState => ({
  ...s,
  pending: 0n,
  window: null,
  periodEnd: pe,
  periodLoss: pl,
  haltedUntil: halted,
  tradeAfter: after,
});

describe("vault encoders (vectors from validators/vault.ak)", () => {
  it("hashes the return datum as vector_return_datum_hash", () => {
    expect(cbor(RETURN_DATUM)).toBe("d8799f4768616e646f6666ff");
    expect(RETURN_DATUM_HASH).toBe("f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55ad");
  });

  it("encodes a Minswap leg datum as vector_minswap_leg_datum", () => {
    const d = minswapLegDatum(legM, VAULT_HASH, VAULT_ADDRESS);
    expect(cbor(d)).toBe(
      "d8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd87a80ffd87b9f5820f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55adffd8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd87a80ffd87b9f5820f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55adffd8799f581cd6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b58201111111111111111111111111111111111111111111111111111111111111111ffd8799fd87a80d8799f1a01312d00ff1a00989680d87980ff1a001e8480d8799f9f1a000927c01a000493e0ffffff",
    );
    expect(resolveDataHash(d)).toBe("3255e0655a0242367dee47a7937db5719454e222ecad4d9bdb340213b4c47b7c");
  });

  it("encodes a Sundae leg datum as vector_sundae_leg_datum", () => {
    expect(cbor(sundaeLegDatum(legS, VAULT_HASH, VAULT_ADDRESS))).toBe(
      "d8799fd87f9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd8799fd8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd87a80ffd8799fd8799f4768616e646f6666ffffff1a000f42401a000f4240582000e9364343e08e20c13994e753b462def14bff956fd6b53245273ec5f8f0a8879f9f581ce6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989daed87b9f9f9fd8799f581cdddddddddddddddddddddddddddddddddddddddddddddddddddddddd4474555344ff1a00989680ffff9f9fd8799f4040ff1a016e3600ffffffff9f581cab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6d87980ffffd87980ff",
    );
  });

  it("encodes a state with an open window as vector_state_with_window", () => {
    const hex = cbor(vaultStateData(openState));
    expect(hex).toBe(
      "d8799f1a0bebc20002d8799fd8799f1a0bebc2001a05f5e1001a01312d001a029f63001a000927c0ffff000000000000ff",
    );
    expect(decodeVaultState(hex)).toEqual(openState);
    expect(decodeVaultState(cbor(vaultStateData(INITIAL_STATE)))).toEqual(INITIAL_STATE);
  });

  it("wraps a 17-field settings record and reads its limits back", () => {
    const settings: VaultSettings = {
      paused: false,
      agent: "22".repeat(28),
      venues: [
        { credential: { kind: "script", hash: "f1".repeat(28) }, venue: { kind: "minswapV2", rule: minswapRule(VAULT_HASH, VAULT_ADDRESS, LP), lpAsset: LP } },
        {
          credential: { kind: "script", hash: "f2".repeat(28) },
          venue: { kind: "sundae", rule: sundaeRule(VAULT_HASH, VAULT_ADDRESS, SUNDAE_CONFIG), swapModule: SWAP_MODULE, otherConstraints: FAIRNESS },
        },
      ],
      allowedAssets: [{ policy: TOKEN.policy, names: [TOKEN.name] }],
      minProfitLovelace: ADA,
      minProfitToken: ADA,
      maxLegLovelace: 100n * ADA,
      maxLegToken: 100n * ADA,
      maxBatcherFee: 2_500_000n,
      maxWindowMs: 600_000n,
      withdrawWindowMs: 600_000n,
      periodMs: DAY,
      maxLossPerPeriod: 20n * ADA,
      depositCap: 10_000n * ADA,
      mgmtFeeBps: 200n,
      perfFeeBps: 2_000n,
      feeRecipient: VAULT_ADDRESS,
    };
    const json = deserializeDatum(cbor(vaultSettingsData(settings)));
    const l = decodeSettingsLimits(json);
    expect(l.maxBatcherFee).toBe(2_500_000n);
    expect(l.withdrawWindowMs).toBe(600_000n);
    expect(l.perfFeeBps).toBe(2_000n);
    expect(l.agent).toBe("22".repeat(28));
    expect(l.paused).toBe(false);
  });
});

describe("leg terms and the paired-limit book", () => {
  it("reads the fixtures' legs as the adapters do", () => {
    expect(minswapLegTerms(legM)).toEqual<LegTerms>({
      offerLovelace: 20n * ADA,
      offerToken: 0n,
      receiveLovelace: 0n,
      receiveToken: 10n * ADA,
      fee: 2n * ADA,
      expiry: 600_000n,
    });
    expect(minswapLegTerms({ ...legM, maxTip: 3n * ADA }).fee).toBe(3n * ADA);
    expect(sundaeLegTerms(legS)).toEqual<LegTerms>({
      offerLovelace: 0n,
      offerToken: 10n * ADA,
      receiveLovelace: 24n * ADA,
      receiveToken: 0n,
      fee: ADA,
      expiry: null,
    });
  });

  it("totals honest_open: +1 ADA if both fill, mediant 20/44", () => {
    const book = openBook([
      { terms: minswapLegTerms(legM), lovelace: 24n * ADA, token: 0n },
      { terms: sundaeLegTerms(legS), lovelace: 3n * ADA, token: 10n * ADA },
    ]);
    expect(book).toEqual({
      legs: 2,
      heldLovelace: 27n * ADA,
      heldToken: 10n * ADA,
      netLovelace: ADA,
      netToken: 0n,
      priceNum: 20n * ADA,
      priceDen: 44n * ADA,
    });
  });
});

describe("close the books (cases from validators/vault.ak)", () => {
  it("records a profit without charging the period (merge_closes_books_with_profit)", () => {
    expect(windowResult(openState.window!, 201n * ADA, 100n * ADA)).toBe(ADA);
    expect(closeBooks(openState, limits, 201n * ADA, 100n * ADA, 701_000n)).toEqual(closed(openState, DAY, 0n, 0n, 1_301_000n));
  });

  it("charges a loss (cancel_closes_books_with_loss)", () => {
    expect(closeBooks(openState, limits, 198n * ADA, 100n * ADA, 701_000n)).toEqual(
      closed(openState, DAY, 2n * ADA, 0n, 1_301_000n),
    );
  });

  it("halts only past the budget", () => {
    const at18 = { ...openState, periodEnd: DAY, periodLoss: 18n * ADA };
    expect(closeBooks(at18, limits, 198n * ADA, 100n * ADA, 701_000n)).toEqual(closed(at18, DAY, 20n * ADA, 0n, 1_301_000n));
    const at19 = { ...openState, periodEnd: DAY, periodLoss: 19n * ADA };
    expect(closeBooks(at19, limits, 198n * ADA, 100n * ADA, 701_000n)).toEqual(closed(at19, DAY, 21n * ADA, DAY, 1_301_000n));
  });

  it("resets on a new period and never on an earlier one", () => {
    const at19 = { ...openState, periodEnd: DAY, periodLoss: 19n * ADA };
    const lo = DAY + 700_000n;
    expect(closeBooks(at19, limits, 198n * ADA, 100n * ADA, lo + 1_000n)).toEqual(
      closed(at19, 2n * DAY, 2n * ADA, 0n, lo + 1_000n + 600_000n),
    );
    const later = { ...openState, periodEnd: 2n * DAY, periodLoss: 5n * ADA };
    expect(closeBooks(later, limits, 198n * ADA, 100n * ADA, 701_000n)).toEqual(
      closed(later, 2n * DAY, 7n * ADA, 0n, 1_301_000n),
    );
  });

  it("rounds a loss down, as Plutus divideInteger", () => {
    expect(floorDiv(-7n, 2n)).toBe(-4n);
    expect(floorDiv(7n, 2n)).toBe(3n);
    expect(floorDiv(-8n, 2n)).toBe(-4n);
    // 1 lovelace short at a price of 3 tUSD per 2 lovelace: -2/3 rounds to -1.
    const w = { startLovelace: 0n, startToken: 0n, priceNum: 3n, priceDen: 2n, windowEnd: 0n };
    expect(windowResult(w, 0n, -1n)).toBe(-1n);
  });
});

describe("vault arithmetic", () => {
  const pool = { a: 100n * ADA, u: 50n * ADA };

  it("mints shares pro rata, rounding down", () => {
    expect(depositShares(100n * ADA, pool, 10n * ADA, 5n * ADA)).toBe(10n * ADA);
    expect(depositShares(100n * ADA, pool, 3n, 1n)).toBe(2n);
    expect(depositShares(0n, { a: 2n * ADA, u: 0n }, 100n * ADA, 50n * ADA)).toBe(100n * ADA);
  });

  it("pays out pro rata, rounding down", () => {
    expect(withdrawAmounts(100n * ADA, pool, 3n)).toEqual({ a: 3n, u: 1n });
  });

  it("matches the validator's fee vectors", () => {
    const even = { a: 100n * ADA, u: 100n * ADA };
    expect(growth(100n * ADA, even)).toBe(1_000_000n);
    expect(feeShares(100n * ADA, even, YEAR_MS, 1_000_000n, 200n, 2_000n)).toEqual({
      mgmt: 2n * ADA,
      perf: 0n,
      hwm: 1_000_000n,
    });
    expect(feeShares(100n * ADA, even, 0n, 800_000n, 200n, 2_000n)).toEqual({
      mgmt: 0n,
      perf: 4_166_666n,
      hwm: 1_000_000n,
    });
    expect(feeShares(100n * ADA, even, 0n, 1_200_000n, 200n, 2_000n)).toEqual({ mgmt: 0n, perf: 0n, hwm: 1_200_000n });
  });

  it("anchors periods to multiples of the period length", () => {
    expect(periodEnd(1_000n, DAY)).toBe(DAY);
    expect(periodEnd(DAY, DAY)).toBe(2n * DAY);
  });
});

describe.skipIf(!hasBundledBlueprint())("vault scripts", () => {
  it("shares one hash between the vault and its tokens", () => {
    const s = vaultScripts(
      {
        settingsPolicy: "11".repeat(28),
        settingsName: "736574",
        tokenPolicy: "dd".repeat(28),
        tokenName: "74555344",
        seed: { txHash: ZERO_TX, outputIndex: 0 },
      },
      0,
    );
    expect(s.vaultHash).toHaveLength(56);
    for (const unit of [s.threadUnit, s.shareUnit, s.ordUnit]) expect(unit.startsWith(s.vaultHash)).toBe(true);
    expect(s.ordUnit).toBe(s.vaultHash + "4f5244");
    expect(s.vaultAddress.startsWith("addr_test1")).toBe(true);
    expect(s.orderBookAddress).not.toBe(s.vaultAddress);
  });
});
