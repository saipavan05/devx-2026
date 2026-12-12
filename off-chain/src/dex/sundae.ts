// SundaeSwap v4 on preprod: the order script, its reference script, and the
// modules a vault's leg names. A leg's owner is Script(vault), so its cancel
// needs the vault's withdraw handler to run (a zero withdrawal from the vault's
// stake credential, added by HandoffVault.cancel).
import { mConStr0, type UTxO } from "@meshsdk/core";
import { scriptHashToBech32 } from "@meshsdk/core-cst";

import type { LegSpend, SundaeLegSpec } from "../handoff.js";

export const SUNDAE_PREPROD = {
  orderHash: "2d066c461f37f3a41d2b2e57df0bff04cdf1ac799d06cb103f685ff2",
  orderRef: { txHash: "b5ad7198aaca2bee2813a4568af5f21db4dfa704fa0f783359a7e4b9857efcbe", outputIndex: 0 },
  config: "00e9364343e08e20c13994e753b462def14bff956fd6b53245273ec5f8f0a887",
  swapModule: "e6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989dae",
  fairnessModule: "ab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6",
  poolNft: { policy: "a7a054cbb875e4882f1f3248a078643e66f3d00271c0a74f4d85b477", name: "000de14030e0f2a46cf6e68cc76876f8e0ff2241876d5a0f75b1ba43c66b954b" },
  /** The pool's constant-sum curve: 53 tUSD per 100 ADA, 0.5 % fee. */
  curve: { priceNum: 53n, priceDen: 100n, feeBps: 50n },
  budget: 1_280_000n,
};

export type SundaeDeployment = typeof SUNDAE_PREPROD;

export const sundaeOrderAddress = (d: SundaeDeployment = SUNDAE_PREPROD, networkId: 0 | 1 = 0) =>
  scriptHashToBech32(d.orderHash, undefined, networkId);

/** A leg's venue fields, for `HandoffVault.open`. */
export function sundaeLeg(
  l: { adaIn: boolean; amount: bigint; minimumReceive: bigint; budget?: bigint },
  d: SundaeDeployment = SUNDAE_PREPROD,
  networkId: 0 | 1 = 0,
): SundaeLegSpec {
  return {
    kind: "sundae",
    venueAddress: sundaeOrderAddress(d, networkId),
    adaIn: l.adaIn,
    amount: l.amount,
    minimumReceive: l.minimumReceive,
    budget: l.budget ?? d.budget,
    config: d.config,
    swapModule: d.swapModule,
    otherConstraints: [[d.fairnessModule, mConStr0([])]],
  };
}

/** A live leg spent by its owner: the order script by reference, redeemer Cancel (Constr 0 []). */
export function sundaeCancelSpend(leg: UTxO, d: SundaeDeployment = SUNDAE_PREPROD): LegSpend {
  return {
    utxo: leg,
    script: { reference: d.orderRef, scriptHash: d.orderHash, version: "V3" },
    redeemer: mConStr0([]),
    ownedByVault: true,
  };
}
