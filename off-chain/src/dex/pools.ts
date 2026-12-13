// The live pool UTxOs Open and a close read as reference inputs, found
// through the chain provider by the asset that marks each pool.
import type { IFetcher, UTxO } from "@meshsdk/core";

import type { PoolRef } from "../handoff.js";
import { type AssetClass, decodeMinswapPool, decodeSundaePool, MINSWAP_POOL_NFT_NAME } from "../vault.js";

export type PoolVenue = "minswap" | "sundae";

async function holding(provider: IFetcher, unit: string, also?: string): Promise<UTxO> {
  for (const { address } of await provider.fetchAssetAddresses(unit)) {
    const pool = (await provider.fetchAddressUTxOs(address, unit)).find(
      (u) => u.output.plutusData && (!also || u.output.amount.some((a) => a.unit === also)),
    );
    if (pool) return pool;
  }
  throw new Error(`no pool UTxO holds ${unit}`);
}

/** The Minswap V2 pool of `lpAsset`: it holds the LP supply and the `MSP` NFT. */
export async function minswapPool(provider: IFetcher, lpAsset: AssetClass, token: AssetClass): Promise<PoolRef> {
  const utxo = await holding(provider, lpAsset.policy + lpAsset.name, lpAsset.policy + MINSWAP_POOL_NFT_NAME);
  return { utxo, pool: decodeMinswapPool(utxo.output.plutusData!, token) };
}

/** The SundaeSwap pool holding `nft`; its curve comes from the venue. */
export async function sundaePool(
  provider: IFetcher,
  nft: AssetClass,
  token: AssetClass,
  curve: { priceNum: bigint; priceDen: bigint; feeBps: bigint },
): Promise<PoolRef> {
  const utxo = await holding(provider, nft.policy + nft.name);
  return { utxo, pool: decodeSundaePool(utxo.output.plutusData!, token, curve) };
}

export type PoolFetchers = Partial<Record<PoolVenue, () => Promise<PoolRef>>>;

/** A pool source with `first`'s pool first, as Open records the first leg's price. */
export function poolsFirst(fetchers: PoolFetchers, first: PoolVenue = "minswap") {
  const order = [first, ...(Object.keys(fetchers) as PoolVenue[]).filter((v) => v !== first)];
  return () => Promise.all(order.filter((v) => fetchers[v]).map((v) => fetchers[v]!()));
}
