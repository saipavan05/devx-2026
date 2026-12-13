// Minswap V2 on preprod: the order script, rebuilt from the vendored
// blueprint with preprod's parameters, and the ADA/tUSD pool's LP asset.
// A leg's canceller is Script(vault), so the vault cancels it by spending its
// state in the same transaction, with the order script's CancelOrderByOwner.
import { readFileSync } from "node:fs";

import { applyParamsToScript, type Data, mConStr0, mConStr1, resolveScriptHash, type UTxO } from "@meshsdk/core";

import type { LegSpend } from "../handoff.js";

export const MINSWAP_PREPROD = {
  orderHash: "da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a",
  /** The pool batching script credential, the order script's first parameter. */
  batchingHash: "fb39ea6bb975ea6de4a2c51572234dc584c89beccc09a49934389e51",
  lpAsset: {
    policy: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
    name: "6ec7c72e118a0b8bfad06408e1da769f0907beffeccd7f905426ee76fc504d5d",
  },
  batcherFee: 2_000_000n,
};

const inlineScriptCred = (hash: string): Data => mConStr0([mConStr1([hash])]);

function compiled(title: string): string {
  const bp = JSON.parse(readFileSync(new URL("../../vendor/minswap-v2/plutus.json", import.meta.url), "utf8")) as {
    validators: { title: string; compiledCode: string }[];
  };
  const v = bp.validators.find((x) => x.title === title);
  if (!v) throw new Error(`${title} not in the Minswap blueprint`);
  return v.compiledCode;
}

/** The preprod order script (Plutus V2); its hash is checked against the live one. */
export function minswapOrderScript(): string {
  const expiredCancel = applyParamsToScript(compiled("order_validator.validate_expired_order_cancel"), []);
  const order = applyParamsToScript(compiled("order_validator.validate_order"), [
    inlineScriptCred(MINSWAP_PREPROD.batchingHash),
    inlineScriptCred(resolveScriptHash(expiredCancel, "V2")),
  ]);
  if (resolveScriptHash(order, "V2") !== MINSWAP_PREPROD.orderHash) throw new Error("Minswap order script does not match preprod");
  return order;
}

/** A live leg cancelled by the vault: the order script from `ref`, `CancelOrderByOwner`. */
export function minswapCancelSpend(leg: UTxO, ref: UTxO): LegSpend {
  return { utxo: leg, script: { reference: ref }, redeemer: mConStr1([]) };
}
