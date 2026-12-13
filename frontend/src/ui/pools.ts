// Live venue pools, found as the agent finds them (off-chain/src/dex/pools.ts):
// by the LP asset (Minswap V2) or the pool NFT (SundaeSwap), then decoded with
// the off-chain library's own decoders.
import type { IFetcher, UTxO } from "@meshsdk/core";
import { decodeMinswapPool, decodeSundaePool, MINSWAP_POOL_NFT_NAME, poolPrice, type Pool } from "devx-2026-off-chain";
import type { Deployment } from "../lib/deployment";
import { findHolding } from "../chain/read";
import type { DeploymentExtras } from "./sources";

export type VenuePool = { pool: Pool; ref: string; address: string; price: { num: bigint; den: bigint } };
export type VenueRead = { ok: true; value: VenuePool } | { ok: false; error: string } | null;
export type Pools = { minswap: VenueRead; sundae: VenueRead };

async function holding(p: IFetcher, unit: string, also?: string): Promise<UTxO> {
  const u = await findHolding(p, unit, (x) => !!x.output.plutusData && (!also || x.output.amount.some((a) => a.unit === also)));
  if (!u) throw new Error("No pool UTxO found for this venue");
  return u;
}

const read = async (f: () => Promise<{ utxo: UTxO; pool: Pool }>): Promise<VenueRead> => {
  try {
    const { utxo, pool } = await f();
    return { ok: true, value: { pool, ref: `${utxo.input.txHash}#${utxo.input.outputIndex}`, address: utxo.output.address, price: poolPrice(pool) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
};

export async function loadPools(p: IFetcher, d: Deployment, x: DeploymentExtras): Promise<Pools> {
  const token = { policy: d.tokenPolicy, name: d.tokenName };
  const m = x.minswap;
  const s = x.sundae;
  const [minswap, sundae] = await Promise.all([
    m
      ? read(async () => {
          const utxo = await holding(p, m.lpAsset.policy + m.lpAsset.name, m.lpAsset.policy + MINSWAP_POOL_NFT_NAME);
          return { utxo, pool: decodeMinswapPool(utxo.output.plutusData!, token) };
        })
      : null,
    s
      ? read(async () => {
          const utxo = await holding(p, s.poolNft.policy + s.poolNft.name);
          return { utxo, pool: decodeSundaePool(utxo.output.plutusData!, token, s) };
        })
      : null,
  ]);
  return { minswap, sundae };
}
