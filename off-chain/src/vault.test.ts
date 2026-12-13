import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { deserializeDatum, resolveDataHash, serializeAddressObj, serializeData } from "@meshsdk/core";

import { hasBundledBlueprint } from "./contract.js";
import type { Deployment } from "./deployment.js";
import { SUNDAE_PREPROD, sundaeCancelSpend, sundaeLeg } from "./dex/sundae.js";
import { HandoffVault, type VaultSettingsInstance } from "./handoff.js";
import {
  bandLimits,
  closeBooks,
  decodeMinswapPool,
  decodeSettingsLimits,
  decodeSundaePool,
  decodeVaultState,
  depositShares,
  feeShares,
  floorDiv,
  INITIAL_STATE,
  type LegTerms,
  minswapLegDatum,
  minswapLegTerms,
  minswapRule,
  openBook,
  periodEnd,
  type Pool,
  poolOut,
  poolPrice,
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
  withdrawAllowed,
  withdrawAmounts,
  withinBand,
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
const TREASURY_ADDRESS: string = serializeAddressObj(
  { constructor: 0, fields: [{ constructor: 0, fields: [{ bytes: "44".repeat(28) }] }, { constructor: 1, fields: [] }] } as never,
  0,
);
const SETTINGS_HASH = "36c2bbcc13ec4c44771ec09126890bf9530de1bf4bcffe280af91dc281013208";
const cbor = (d: Parameters<typeof serializeData>[0]) => serializeData(d, "Mesh");

// fixtures: leg M (Minswap) 20 ADA for at least 10 tUSD, fee 2 ADA, expiry
// 600 000, no tip; leg S (Sundae) 10 tUSD for at least 24 ADA, budget 1 ADA.
const legM = {
  lpAsset: LP,
  adaIn: true,
  amount: 20n * ADA,
  minimumReceive: 10n * ADA,
  batcherFee: 2n * ADA,
  expiry: 600_000n,
  killable: false,
};
const SUNDAE_POOL_NFT = { policy: "f3".repeat(28), name: "706f6f6c" };
/** The fixtures' pools: Minswap 10 000 ADA / 5 100 tUSD at 0.3 %; Sundae constant sum at 0.41, 0.5 %. */
const minswapPool: Pool = { kind: "constantProduct", lovelace: 10_000n * ADA, token: 5_100n * ADA, feeAdaIn: 30n, feeTokenIn: 30n };
const sundaePool: Pool = { kind: "constantSum", lovelace: 1_000n * ADA, token: 1_000n * ADA, priceNum: 41n, priceDen: 100n, feeBps: 50n };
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
  window: { startLovelace: 200n * ADA, startToken: 100n * ADA, priceNum: 5_100n * ADA, priceDen: 10_000n * ADA, windowEnd: 600_000n },
};
const poolAtOpen = { num: 5_100n * ADA, den: 10_000n * ADA };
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
      "d8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd87a80ffd87b9f5820f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55adffd8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd87a80ffd87b9f5820f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55adffd8799f581cd6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b58201111111111111111111111111111111111111111111111111111111111111111ffd8799fd87a80d8799f1a01312d00ff1a00989680d87980ff1a001e8480d8799f9f1a000927c000ffffff",
    );
    expect(resolveDataHash(d)).toBe("afe3060d22e187b8a022b27a2dcdc1200fe40b0be4c712a50b13132b7cf5d9d0");
  });

  it("encodes a Sundae leg datum as vector_sundae_leg_datum", () => {
    expect(cbor(sundaeLegDatum(legS, VAULT_HASH, VAULT_ADDRESS))).toBe(
      "d8799fd87f9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd8799fd8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd87a80ffd8799fd8799f4768616e646f6666ffffff1a000f42401a000f4240582000e9364343e08e20c13994e753b462def14bff956fd6b53245273ec5f8f0a8879f9f581ce6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989daed87b9f9f9fd8799f581cdddddddddddddddddddddddddddddddddddddddddddddddddddddddd4474555344ff1a00989680ffff9f9fd8799f4040ff1a016e3600ffffffff9f581cab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6d87980ffffd87980ff",
    );
  });

  it("encodes a state with an open window as vector_state_with_window", () => {
    const hex = cbor(vaultStateData(openState));
    expect(hex).toBe(
      "d8799f1a0bebc20002d8799fd8799f1a0bebc2001a05f5e1001b000000012ffbd3001b00000002540be4001a000927c0ffff0000000000ff",
    );
    expect(decodeVaultState(hex)).toEqual(openState);
    expect(decodeVaultState(cbor(vaultStateData(INITIAL_STATE)))).toEqual(INITIAL_STATE);
  });

  it("encodes the fixtures' settings as vector_settings_datum and reads its limits back", () => {
    const settings: VaultSettings = {
      paused: false,
      agent: "22".repeat(28),
      venues: [
        { credential: { kind: "script", hash: "f1".repeat(28) }, venue: { kind: "minswapV2", rule: minswapRule(VAULT_HASH, VAULT_ADDRESS, LP), lpAsset: LP } },
        {
          credential: { kind: "script", hash: "f2".repeat(28) },
          venue: {
            kind: "sundae",
            rule: sundaeRule(VAULT_HASH, VAULT_ADDRESS, SUNDAE_CONFIG),
            swapModule: SWAP_MODULE,
            otherConstraints: FAIRNESS,
            poolNft: SUNDAE_POOL_NFT,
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
      periodMs: DAY,
      maxLossPerPeriod: 20n * ADA,
      depositCap: 10_000n * ADA,
      minDepositLovelace: 1_000n * ADA,
      mgmtFeeBps: 200n,
      feeRecipient: TREASURY_ADDRESS,
    };
    const hex = cbor(vaultSettingsData(settings));
    expect(resolveDataHash(vaultSettingsData(settings))).toBe(SETTINGS_HASH);
    const l = decodeSettingsLimits(deserializeDatum(hex));
    expect(l.maxBatcherFee).toBe(2_500_000n);
    expect(l.maxPriceDeviationBps).toBe(300n);
    expect(l.maxLegsPerWindow).toBe(2n);
    expect(l.minDepositLovelace).toBe(1_000n * ADA);
    expect(l.withdrawWindowMs).toBe(600_000n);
    expect(l.mgmtFeeBps).toBe(200n);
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
    expect(sundaeLegTerms(legS)).toEqual<LegTerms>({
      offerLovelace: 0n,
      offerToken: 10n * ADA,
      receiveLovelace: 24n * ADA,
      receiveToken: 0n,
      fee: ADA,
      expiry: null,
    });
  });

  it("totals honest_open: +1 ADA if both fill", () => {
    const book = openBook([
      { terms: minswapLegTerms(legM), lovelace: 24n * ADA, token: 0n },
      { terms: sundaeLegTerms(legS), lovelace: 3n * ADA, token: 10n * ADA },
    ]);
    expect(book).toEqual({ legs: 2, heldLovelace: 27n * ADA, heldToken: 10n * ADA, netLovelace: ADA, netToken: 0n });
  });

  it("prices legs against the pools as the validator does", () => {
    expect(poolOut(minswapPool, true, 20n * ADA)).toBe(10_149_162n);
    expect(poolOut(sundaePool, false, 10n * ADA)).toBe(24_268_292n);
    expect(poolOut(sundaePool, false, 5n * ADA)).toBe(12_134_146n);
    // open_sundae_limit_at_band_top / _bottom and the refusals one unit out.
    expect(withinBand(24_996_340n, 24_268_292n, 300n)).toBe(true);
    expect(withinBand(24_996_341n, 24_268_292n, 300n)).toBe(false);
    expect(withinBand(23_540_244n, 24_268_292n, 300n)).toBe(true);
    expect(withinBand(23_540_243n, 24_268_292n, 300n)).toBe(false);
    expect(bandLimits(24_268_292n, 300n)).toEqual({ min: 23_540_244n, max: 24_996_340n });
    expect(withinBand(10_453_636n, 10_149_162n, 300n)).toBe(true);
    expect(withinBand(10_453_637n, 10_149_162n, 300n)).toBe(false);
    expect(poolPrice(minswapPool)).toEqual(poolAtOpen);
    expect(poolPrice(sundaePool)).toEqual({ num: 41n, den: 100n });
  });

  it("reads the live preprod pool datums as the dex.ak tests do", () => {
    const tusd = { policy: "2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b0", name: "74555344" };
    const m = decodeMinswapPool(PREPROD_MINSWAP_POOL, tusd);
    expect(m).toEqual({ kind: "constantProduct", lovelace: 31_996_668n, token: 14_071_295n, feeAdaIn: 100n, feeTokenIn: 100n });
    expect(poolOut(m, true, 2_000_000n)).toBe(820_008n);
    const s = decodeSundaePool(PREPROD_SUNDAE_POOL, tusd, { priceNum: 53n, priceDen: 100n, feeBps: 50n });
    expect(s).toEqual({ kind: "constantSum", lovelace: 32_000_000n, token: 14_845_300n, priceNum: 53n, priceDen: 100n, feeBps: 50n });
    expect(poolOut(s, true, 2_000_000n)).toBe(1_054_700n);
    expect(poolOut(s, true, 100_000_000n)).toBe(14_845_300n);
  });
});

describe("close the books (cases from validators/vault.ak)", () => {
  const sundae = { num: 41n, den: 100n };
  const close = (s: VaultState, a2: bigint, u2: bigint, t1: bigint, prices = [poolAtOpen, sundae]) => closeBooks(s, limits, a2, u2, t1, prices);

  it("records a profit without charging the period (merge_closes_books_with_profit)", () => {
    expect(windowResult(openState.window!, 201n * ADA, 100n * ADA)).toBe(ADA);
    expect(close(openState, 201n * ADA, 100n * ADA, 701_000n)).toEqual(closed(openState, DAY, 0n, 0n, 1_301_000n));
  });

  it("values the window at the lowest result over Open's and every pool's price (priced_close)", () => {
    const pushed = { ...openState, window: { ...openState.window!, priceNum: 2_550n * ADA } };
    const loss = closed(pushed, DAY, 2_392_157n, 0n, 1_301_000n);
    expect(close(pushed, 178n * ADA, 110n * ADA, 701_000n)).toEqual(loss);
    const atPushedClose = closed(openState, DAY, 2_392_157n, 0n, 1_301_000n);
    expect(close(openState, 178n * ADA, 110n * ADA, 701_000n, [{ num: 2_550n * ADA, den: 10_000n * ADA }, sundae])).toEqual(atPushedClose);
    // close_reads_sundae_pool
    expect(close(openState, 178n * ADA, 110n * ADA, 701_000n)).toEqual(atPushedClose);
  });

  it("lets no single pool set the price (close_with_both_pools_halts)", () => {
    const at19 = { ...openState, periodEnd: DAY, periodLoss: 19n * ADA, window: { ...openState.window!, priceNum: 41n, priceDen: 100n } };
    expect(close(at19, 178n * ADA, 110n * ADA, 701_000n)).toEqual(closed(at19, DAY, 21_392_157n, DAY, 1_301_000n));
    // Valued at the Sundae price alone, the loss would vanish.
    expect(close(at19, 178n * ADA, 110n * ADA, 701_000n, [sundae])).toEqual(closed(at19, DAY, 19n * ADA, 0n, 1_301_000n));
  });

  it("charges a loss (cancel_closes_books_with_loss)", () => {
    expect(close(openState, 198n * ADA, 100n * ADA, 701_000n)).toEqual(
      closed(openState, DAY, 2n * ADA, 0n, 1_301_000n),
    );
  });

  it("halts only past the budget", () => {
    const at18 = { ...openState, periodEnd: DAY, periodLoss: 18n * ADA };
    expect(close(at18, 198n * ADA, 100n * ADA, 701_000n)).toEqual(closed(at18, DAY, 20n * ADA, 0n, 1_301_000n));
    const at19 = { ...openState, periodEnd: DAY, periodLoss: 19n * ADA };
    expect(close(at19, 198n * ADA, 100n * ADA, 701_000n)).toEqual(closed(at19, DAY, 21n * ADA, DAY, 1_301_000n));
  });

  it("resets on a new period and never on an earlier one", () => {
    const at19 = { ...openState, periodEnd: DAY, periodLoss: 19n * ADA };
    const lo = DAY + 700_000n;
    expect(close(at19, 198n * ADA, 100n * ADA, lo + 1_000n)).toEqual(
      closed(at19, 2n * DAY, 2n * ADA, 0n, lo + 1_000n + 600_000n),
    );
    const later = { ...openState, periodEnd: 2n * DAY, periodLoss: 5n * ADA };
    expect(close(later, 198n * ADA, 100n * ADA, 701_000n)).toEqual(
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

const PREPROD_MINSWAP_POOL =
  "d8799fd8799fd87a9f581cfb39ea6bb975ea6de4a2c51572234dc584c89beccc09a49934389e51ffffd8799f4040ffd8799f581c2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b04474555344ff1a0143b0141a01e83afc1a00d6b5ff18641864d8799f190682ffd87980ff";
const PREPROD_SUNDAE_POOL =
  "d8799f9f9fd8799f4040ff1a01e84800ff9fd8799f581c2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b04474555344ff1a00e28574ffff1abd8edbd41abd8af3001abd8af300581c30e0f2a46cf6e68cc76876f8e0ff2241876d5a0f75b1ba43c66b954b9fd8799f1864d87a809f581cb22b5293a1d6265a5a02564436bf35f6f3cef85654f565c2759cce4b581c1735ce824f52913fdae7e03a9005c35b4eb56aaa793c51d1b20e904d581ce2a916c7a20f53970e7270dd27918b5104a3dfe06dcf47ecd0395844ffffd8799f18c8d87a809f581ccb4795b8c101099e2bd0f8923c6f10f618ab1f2b552b8c18ffb25416ffffd8799f01d87a809f581cd0fe277f9969b57c3c265311b4dfff277588ae036fc0c408d367d515ffffff9f9f581cb22b5293a1d6265a5a02564436bf35f6f3cef85654f565c2759cce4b582046a0bc7a934cf96e6a6b6632db82280a08863817e51a10af4076abe8a7659333ff9f581c1735ce824f52913fdae7e03a9005c35b4eb56aaa793c51d1b20e904d5820eb6bb8b0bf94e9d1bfa3870659f3082e15e247eaf9b3eb586d4492285d33d55fff9f581ce2a916c7a20f53970e7270dd27918b5104a3dfe06dcf47ecd03958444180ff9f581ccb4795b8c101099e2bd0f8923c6f10f618ab1f2b552b8c18ffb254165820b7afc0e9c25e4fa2933e0ed75b11024f44b271223ddeb5e919c9ed09489e29a1ff9f581cd0fe277f9969b57c3c265311b4dfff277588ae036fc0c408d367d5155820c8fe18899b9e814e006db1238bddcf49041592351085b939edf91305272ae674ffff1a004c4b40d87980ff";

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

  it("leaves no shares or at least 1 000 000 (withdraw_leaving_share_floor)", () => {
    expect(withdrawAllowed(100n * ADA, 100n * ADA)).toBe(true);
    expect(withdrawAllowed(100n * ADA, 99n * ADA)).toBe(true);
    expect(withdrawAllowed(100n * ADA, 99n * ADA + 1n)).toBe(false);
    expect(withdrawAllowed(1_000n * ADA, 1_000n * ADA - 1n)).toBe(false);
    expect(withdrawAllowed(100n * ADA, 0n)).toBe(false);
    expect(withdrawAllowed(100n * ADA, 100n * ADA + 1n)).toBe(false);
  });

  it("matches the validator's management fee (fees_management_for_a_year)", () => {
    expect(feeShares(100n * ADA, YEAR_MS, 200n)).toBe(2n * ADA);
    expect(feeShares(100n * ADA, 1n, 200n)).toBe(0n);
  });

  it("anchors periods to multiples of the period length", () => {
    expect(periodEnd(1_000n, DAY)).toBe(DAY);
    expect(periodEnd(DAY, DAY)).toBe(2n * DAY);
  });
});

describe.skipIf(!hasBundledBlueprint())("SundaeSwap legs", () => {
  const params = {
    settingsPolicy: "11".repeat(28),
    settingsName: "736574",
    tokenPolicy: "dd".repeat(28),
    tokenName: "74555344",
    seed: { txHash: ZERO_TX, outputIndex: 0 },
  };
  const vault = new HandoffVault({ provider: {} as never, network: "preprod", wallet: {} as never }, params, {} as VaultSettingsInstance);
  const { vaultHash, vaultAddress, ordUnit } = vault.scripts;

  it("places a tUSD-in leg with the adapter's datum, budget, deposit and one ORD", () => {
    const spec = sundaeLeg({ adaIn: false, amount: 10n * ADA, minimumReceive: 24n * ADA, budget: ADA });
    const out = vault.legOutput(spec, 600_000n);
    expect(out.address).toBe(spec.venueAddress);
    expect(out.datum).toEqual(
      sundaeLegDatum(
        { ...legS, config: SUNDAE_PREPROD.config, swapModule: SUNDAE_PREPROD.swapModule, otherConstraints: [[SUNDAE_PREPROD.fairnessModule, { alternative: 0, fields: [] }]] },
        vaultHash,
        vaultAddress,
      ),
    );
    expect(out.terms).toEqual(sundaeLegTerms(legS));
    expect(out.value).toEqual({ lovelace: 3n * ADA, [ordUnit]: 1n, [params.tokenPolicy + params.tokenName]: 10n * ADA });
  });

  it("places an ADA-in leg holding its offer, the budget and the deposit", () => {
    const out = vault.legOutput(sundaeLeg({ adaIn: true, amount: 20n * ADA, minimumReceive: 10n * ADA }), 600_000n);
    expect(out.value).toEqual({ lovelace: 20n * ADA + SUNDAE_PREPROD.budget + 2n * ADA, [ordUnit]: 1n });
    expect(out.terms).toMatchObject({ offerLovelace: 20n * ADA, receiveToken: 10n * ADA, fee: SUNDAE_PREPROD.budget, expiry: null });
  });

  it("cancels through the order script's reference with Cancel and the vault's withdraw path", () => {
    const leg = { input: { txHash: ZERO_TX, outputIndex: 1 }, output: { address: "", amount: [] } };
    expect(sundaeCancelSpend(leg)).toEqual({
      utxo: leg,
      script: { reference: SUNDAE_PREPROD.orderRef, scriptHash: SUNDAE_PREPROD.orderHash, version: "V3" },
      redeemer: { alternative: 0, fields: [] },
      ownedByVault: true,
    });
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

  it("built from this blueprint, match the preprod deployment", () => {
    const dep = JSON.parse(
      readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf8"),
    ) as Deployment;
    const s = vaultScripts(dep.vault, 0);
    expect(s.vaultHash).toBe(dep.vaultHash);
    expect(s.vaultAddress).toBe(dep.vaultAddress);
    expect(s.orderBookHash).toBe(dep.orderBookHash);
    expect(s.orderBookAddress).toBe(dep.orderBookAddress);
  });
});
