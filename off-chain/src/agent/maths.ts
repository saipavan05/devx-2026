// Integer swap maths for the two venues, mirroring the DEX validators.
import type { Direction, Pool } from "./types.js";

const MINSWAP_FEE_DEN = 10_000n;

/** Minswap V2 `calculate_amount_out` (constant product, fee on the input). */
export function constantProductOut(rIn: bigint, rOut: bigint, amountIn: bigint, feeNum: bigint): bigint {
  const inWithFee = (MINSWAP_FEE_DEN - feeNum) * amountIn;
  return (inWithFee * rOut) / (MINSWAP_FEE_DEN * rIn + inWithFee);
}

/** Quote for `amountIn` on `pool`; 0 when the pool cannot pay it. */
export function quote(pool: Pool, dir: Direction, amountIn: bigint): bigint {
  if (amountIn <= 0n) return 0n;
  if (pool.venue === "minswap") {
    return dir === "adaToUsd"
      ? constantProductOut(pool.reserveAda, pool.reserveUsd, amountIn, pool.feeAdaIn)
      : constantProductOut(pool.reserveUsd, pool.reserveAda, amountIn, pool.feeUsdIn);
  }
  const keep = pool.feeDen - pool.feeNum;
  const out =
    dir === "adaToUsd"
      ? (amountIn * pool.wAda * keep) / (pool.wUsd * pool.feeDen)
      : (amountIn * pool.wUsd * keep) / (pool.wAda * pool.feeDen);
  const have = dir === "adaToUsd" ? pool.reserveUsd : pool.reserveAda;
  return out > have ? 0n : out;
}

/** Largest input a pool can take in a direction before it runs dry (constant sum) or without bound. */
export function maxInput(pool: Pool, dir: Direction): bigint {
  if (pool.venue === "minswap") return dir === "adaToUsd" ? pool.reserveAda : pool.reserveUsd;
  const keep = pool.feeDen - pool.feeNum;
  return dir === "adaToUsd"
    ? (pool.reserveUsd * pool.wUsd * pool.feeDen) / (pool.wAda * keep)
    : (pool.reserveAda * pool.wAda * pool.feeDen) / (pool.wUsd * keep);
}
