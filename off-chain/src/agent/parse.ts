// Pure parsers: backend JSON in, typed market data out. No network here.
import type { BookOrder, MinswapPool, PlutusJson, RawUtxo, SundaePool } from "./types.js";

export const MINSWAP_LP = {
  policy: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
  name: "6ec7c72e118a0b8bfad06408e1da769f0907beffeccd7f905426ee76fc504d5d",
};
export const SUNDAE_POOL_NFT = {
  policy: "a7a054cbb875e4882f1f3248a078643e66f3d00271c0a74f4d85b477",
  name: "000de14030e0f2a46cf6e68cc76876f8e0ff2241876d5a0f75b1ba43c66b954b",
};
/** Sundae v4 does not put the curve in the datum; these are the preprod pool's. */
export const SUNDAE_CURVE = { wAda: 53n, wUsd: 100n, feeNum: 5n, feeDen: 1000n };

const TUSD_POLICY = "2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b0";
const TUSD_NAME = "74555344";

// --- Koios -------------------------------------------------------------------

type KoiosAsset = { policy_id: string; asset_name: string | null; quantity: string };
export type KoiosUtxo = {
  tx_hash: string;
  tx_index: number;
  address: string;
  value: string;
  inline_datum?: { value?: PlutusJson } | null;
  asset_list?: KoiosAsset[] | null;
  is_spent?: boolean;
};

export function fromKoios(u: KoiosUtxo): RawUtxo {
  return {
    ref: { txHash: u.tx_hash, index: u.tx_index },
    address: u.address,
    lovelace: BigInt(u.value),
    assets: (u.asset_list ?? []).map((a) => ({
      policy: a.policy_id,
      name: a.asset_name ?? "",
      quantity: BigInt(a.quantity),
    })),
    datum: u.inline_datum?.value ?? null,
    spent: u.is_spent === true,
  };
}

// --- Plutus JSON helpers -----------------------------------------------------

const bad = (what: string): never => {
  throw new Error(`unexpected datum shape: ${what}`);
};

function intAt(d: PlutusJson | undefined, what: string): bigint {
  if (d?.int === undefined) bad(what);
  return BigInt(d!.int!);
}
function fieldsOf(d: PlutusJson | null | undefined, what: string): PlutusJson[] {
  if (!d?.fields) bad(what);
  return d!.fields!;
}
const hasAsset = (u: RawUtxo, a: { policy: string; name: string }) =>
  u.assets.some((x) => x.policy === a.policy && x.name === a.name && x.quantity > 0n);

// --- Minswap V2 --------------------------------------------------------------

/**
 * The pool UTxO for the ADA/tUSD LP asset. Pool datum fields (minswap-dex-v2): 0 stake
 * credential, 1 assetA, 2 assetB, 3 total liquidity, 4 reserveA, 5 reserveB,
 * 6 fee A in, 7 fee B in, 8 fee-sharing, 9 dynamic fee.
 */
export function parseMinswapPool(utxos: RawUtxo[]): MinswapPool | null {
  const u = utxos.find((x) => !x.spent && x.datum && hasAsset(x, MINSWAP_LP));
  if (!u) return null;
  const f = fieldsOf(u.datum, "minswap pool");
  const [a, b] = [f[1], f[2]];
  if (a?.fields?.[0]?.bytes !== "" || b?.fields?.[0]?.bytes !== TUSD_POLICY || b?.fields?.[1]?.bytes !== TUSD_NAME) {
    bad("minswap pair is not ADA/tUSD");
  }
  return {
    venue: "minswap",
    ref: u.ref,
    reserveAda: intAt(f[4], "reserveA"),
    reserveUsd: intAt(f[5], "reserveB"),
    feeAdaIn: intAt(f[6], "feeA"),
    feeUsdIn: intAt(f[7], "feeB"),
  };
}

// --- Sundae v4 ---------------------------------------------------------------

/** Datum field 0 is a list of `[assetClass, amount]` pairs, the pool's reserves. */
export function parseSundaePool(utxos: RawUtxo[], curve = SUNDAE_CURVE): SundaePool | null {
  const u = utxos.find((x) => !x.spent && x.datum && hasAsset(x, SUNDAE_POOL_NFT));
  if (!u) return null;
  const pairs = fieldsOf(u.datum, "sundae pool")[0]?.list ?? bad("sundae reserves");
  let ada: bigint | undefined;
  let usd: bigint | undefined;
  for (const p of pairs) {
    const [ac, q] = [p.list?.[0], p.list?.[1]];
    const [pol, nm] = [ac?.fields?.[0]?.bytes, ac?.fields?.[1]?.bytes];
    if (pol === "" && nm === "") ada = intAt(q, "ada reserve");
    else if (pol === TUSD_POLICY && nm === TUSD_NAME) usd = intAt(q, "tUSD reserve");
  }
  if (ada === undefined || usd === undefined) bad("sundae pool is not ADA/tUSD");
  return { venue: "sundae", ref: u.ref, reserveAda: ada!, reserveUsd: usd!, ...curve };
}

// --- order_book --------------------------------------------------------------

/**
 * `OrderDatum { owner, asset_a, asset_b, ask_num, ask_den, bid_num, bid_den,
 * prev_input }` (on-chain/lib/handoff/types.ak). Orders on other pairs are skipped;
 * `tusd` defaults to the preprod token and is overridden on a devnet.
 */
export function parseBookOrders(utxos: RawUtxo[], tusd = { policy: TUSD_POLICY, name: TUSD_NAME }): BookOrder[] {
  const out: BookOrder[] = [];
  for (const u of utxos) {
    if (u.spent || !u.datum) continue;
    const f = u.datum.fields;
    if (!f || f.length < 7) continue;
    const [pa, na] = [f[1]?.fields?.[0]?.bytes, f[1]?.fields?.[1]?.bytes];
    const [pb, nb] = [f[2]?.fields?.[0]?.bytes, f[2]?.fields?.[1]?.bytes];
    if (pa !== "" || na !== "" || pb !== tusd.policy || nb !== tusd.name) continue;
    const owner = f[0]!;
    const q = (a: { policy: string; name: string }) =>
      u.assets.find((x) => x.policy === a.policy && x.name === a.name)?.quantity ?? 0n;
    out.push({
      ref: u.ref,
      ownerKind: Number(owner.constructor) === 1 ? "script" : "key",
      ownerHash: owner.fields?.[0]?.bytes ?? "",
      askNum: intAt(f[3], "ask_num"),
      askDen: intAt(f[4], "ask_den"),
      bidNum: intAt(f[5], "bid_num"),
      bidDen: intAt(f[6], "bid_den"),
      ada: u.lovelace,
      usd: q(tusd),
    });
  }
  return out;
}
