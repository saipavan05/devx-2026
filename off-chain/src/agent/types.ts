// Shared shapes for the agent's decision layer. Amounts are bigint: lovelace and raw tUSD.

export type Asset = { policy: string; name: string };
export const ADA: Asset = { policy: "", name: "" };
export const TUSD: Asset = {
  policy: "2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b0",
  name: "74555344",
};

export type OutRef = { txHash: string; index: number };

/** Plutus data in the JSON form Koios and Mesh's `deserializeDatum` both produce. */
export type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  list?: PlutusJson[];
  map?: { k: PlutusJson; v: PlutusJson }[];
  int?: number | bigint | string;
  bytes?: string;
};

/** A UTxO as the readers return it, whatever the backend. */
export type RawUtxo = {
  ref: OutRef;
  address: string;
  lovelace: bigint;
  assets: { policy: string; name: string; quantity: bigint }[];
  datum: PlutusJson | null;
  spent: boolean;
};

/** Which way a swap runs on the ADA/tUSD pair. */
export type Direction = "adaToUsd" | "usdToAda";

export type MinswapPool = {
  venue: "minswap";
  ref: OutRef;
  reserveAda: bigint;
  reserveUsd: bigint;
  /** Fee in 1/10 000 for an input of ADA and of tUSD. */
  feeAdaIn: bigint;
  feeUsdIn: bigint;
};

/** Sundae v4 constant-sum pool: a fixed price `wAda/wUsd` raw tUSD per lovelace. */
export type SundaePool = {
  venue: "sundae";
  ref: OutRef;
  reserveAda: bigint;
  reserveUsd: bigint;
  wAda: bigint;
  wUsd: bigint;
  feeNum: bigint;
  feeDen: bigint;
};

export type Pool = MinswapPool | SundaePool;

/** An order_book order, `asset_a` = ADA and `asset_b` = tUSD only. Prices are B per A. */
export type BookOrder = {
  ref: OutRef;
  ownerKind: "key" | "script";
  ownerHash: string;
  askNum: bigint;
  askDen: bigint;
  bidNum: bigint;
  bidDen: bigint;
  /** What the order holds now. */
  ada: bigint;
  usd: bigint;
};

/** What the chain says about the vault (decoded by the vault adapter). */
export type VaultView = {
  /** ADA and tUSD in the state UTxO. */
  ada: bigint;
  usd: bigint;
  /** ORD outstanding; 0 means the books are closed. */
  pending: bigint;
  /** ORD sitting at the vault address in returns, not merged yet. */
  returned: bigint;
  /** Opening count of the current window, when known. */
  placed?: bigint;
  windowEnd: bigint;
  periodEnd: bigint;
  periodLoss: bigint;
  haltedUntil: bigint;
  tradeAfter: bigint;
};

/** The agent-relevant part of `VaultSettings`. */
export type Limits = {
  paused: boolean;
  minProfitLovelace: bigint;
  minProfitToken: bigint;
  maxLegLovelace: bigint;
  maxLegToken: bigint;
  maxBatcherFee: bigint;
  /** How far a leg's limit may sit from the pool's output for its size. */
  maxPriceDeviationBps: bigint;
  maxLegsPerWindow: bigint;
  maxWindowMs: bigint;
  withdrawWindowMs: bigint;
  periodMs: bigint;
  maxLossPerPeriod: bigint;
};

export type Snapshot = {
  /** POSIX ms. */
  now: bigint;
  vault: VaultView;
  minswap: MinswapPool | null;
  sundae: SundaePool | null;
  orders: BookOrder[];
};

/** Tunables that are the agent's own, not the chain's. */
export type StrategyConfig = {
  /** Allowed move of the pools between decision and batch, in 1/10 000. */
  slippageBps: bigint;
  /** Batcher fee each venue charges per order, lovelace. */
  batcherFee: { minswap: bigint; sundae: bigint };
  /** ADA locked with each order and refunded with its return. */
  orderDeposit: { minswap: bigint; sundae: bigint };
  /** How long a window lasts, ms. */
  windowMs: bigint;
  /** Validity-interval width the transaction will use, ms. */
  validityMs: bigint;
  /** ADA kept in the vault state untouched by a window. */
  keepLovelace: bigint;
};

export const DEFAULT_CONFIG: StrategyConfig = {
  slippageBps: 50n,
  batcherFee: { minswap: 2_000_000n, sundae: 1_280_000n },
  orderDeposit: { minswap: 2_000_000n, sundae: 2_000_000n },
  windowMs: 10n * 60_000n,
  validityMs: 3n * 60_000n,
  keepLovelace: 2_000_000n,
};

export type Leg = {
  venue: "minswap" | "sundae";
  direction: Direction;
  offer: bigint;
  minReceive: bigint;
  batcherFee: bigint;
  /** Expiry in POSIX ms (the window end). */
  expiry: bigint;
};

export type Fill = {
  order: OutRef;
  /** Amount of ADA taken (buy) or given (sell) at this order. */
  ada: bigint;
  /** Amount of tUSD paid or received. */
  usd: bigint;
  side: "buyAda" | "sellAda";
};

export type Decision =
  | { kind: "none"; reason: string }
  | {
      kind: "arbitrage";
      reason: string;
      fills: [Fill, Fill];
      profitAsset: "ada" | "usd";
      profit: bigint;
    }
  | {
      kind: "open";
      reason: string;
      legs: [Leg, Leg];
      windowEnd: bigint;
      /** Net lovelace if both legs fill at their limits, after batcher fees. */
      guaranteedAda: bigint;
      guaranteedUsd: bigint;
    }
  | { kind: "cancel"; reason: string; live: bigint; returned: bigint }
  | { kind: "merge"; reason: string; returned: bigint };

export interface Strategy {
  decide(snapshot: Snapshot, limits: Limits): Decision;
}
