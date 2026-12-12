import {
  applyParamsToScript,
  builtinByteString,
  type Data,
  deserializeAddress,
  deserializeDatum,
  mConStr,
  mConStr0,
  mConStr1,
  outputReference,
  resolveDataHash,
  resolveScriptHash,
  serializePlutusScript,
  stringToHex,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";
import { findValidator, LANGUAGE_VERSION, type SeedUtxo } from "./contract.js";

// Every encoder mirrors a type in on-chain/lib/handoff/{types,dex}.ak field
// for field; see spec/vault.md. No Node-only dependencies, so a
// browser bundle can import it.

export const THREAD_NAME = stringToHex("vault");
export const SHARE_NAME = stringToHex("HPS");
export const ORD_NAME = stringToHex("ORD");
export const YEAR_MS = 31_536_000_000n;
export const GROWTH_SCALE = 1_000_000n;
export const BPS = 10_000n;
/** Longest validity range of a transaction that closes the books. */
export const MAX_CLOSE_VALIDITY_MS = 900_000n;

// --- Plutus data ------------------------------------------------------------

export type Credential = { kind: "key" | "script"; hash: string };

export function credentialData(c: Credential): Data {
  return c.kind === "key" ? mConStr0([c.hash]) : mConStr1([c.hash]);
}

/** `Address`; the stake part, when present, is an inline credential. */
export function addressData(payment: Credential, stake?: Credential): Data {
  return mConStr0([credentialData(payment), stake ? mConStr0([mConStr0([credentialData(stake)])]) : mConStr1([])]);
}

export function bech32AddressData(address: string): Data {
  const a = deserializeAddress(address);
  const payment: Credential = a.pubKeyHash ? { kind: "key", hash: a.pubKeyHash } : { kind: "script", hash: a.scriptHash };
  const stake: Credential | undefined = a.stakeCredentialHash
    ? { kind: "key", hash: a.stakeCredentialHash }
    : a.stakeScriptCredentialHash
      ? { kind: "script", hash: a.stakeScriptCredentialHash }
      : undefined;
  return addressData(payment, stake);
}

function bool(b: boolean): Data {
  return b ? mConStr1([]) : mConStr0([]);
}

function option(value: Data | null): Data {
  return value === null ? mConStr1([]) : mConStr0([value]);
}

/** A Plutus V3 `OutputReference`: Constr 0 [tx id, index]. */
export function outRefData(ref: SeedUtxo): Data {
  return mConStr0([ref.txHash, BigInt(ref.outputIndex)]);
}

export type AssetClass = { policy: string; name: string };

export const ADA: AssetClass = { policy: "", name: "" };

export function assetClassData(a: AssetClass): Data {
  return mConStr0([a.policy, a.name]);
}

/** The ContractsLibrary `DataCheck` rule language. */
export type DataCheck =
  | { kind: "anything" }
  | { kind: "equals"; value: Data }
  | { kind: "oneOf"; values: Data[] }
  | { kind: "constr"; index: number; fields: DataCheck[] }
  | { kind: "intBetween"; min: bigint; max: bigint }
  | { kind: "bytesOfLength"; length: number };

export function dataCheckData(c: DataCheck): Data {
  switch (c.kind) {
    case "anything":
      return mConStr(0, []);
    case "equals":
      return mConStr(1, [c.value]);
    case "oneOf":
      return mConStr(2, [c.values]);
    case "constr":
      return mConStr(3, [BigInt(c.index), c.fields.map(dataCheckData)]);
    case "intBetween":
      return mConStr(4, [c.min, c.max]);
    case "bytesOfLength":
      return mConStr(5, [BigInt(c.length)]);
  }
}

const anything: DataCheck = { kind: "anything" };
const equals = (value: Data): DataCheck => ({ kind: "equals", value });

/** Inline datum every return carries: `Constr 0 ["handoff"]`. */
export const RETURN_DATUM: Data = mConStr0([stringToHex("handoff")]);
export const RETURN_DATUM_HASH = resolveDataHash(RETURN_DATUM);

// --- Venues ---------------------------------------------------------------------

export type Venue =
  | { kind: "minswapV2"; rule: DataCheck; lpAsset: AssetClass }
  | { kind: "sundae"; rule: DataCheck; swapModule: string; otherConstraints: [string, Data][] };

export function venueData(v: Venue): Data {
  return v.kind === "minswapV2"
    ? mConStr0([dataCheckData(v.rule), assetClassData(v.lpAsset)])
    : mConStr1([dataCheckData(v.rule), v.swapModule, v.otherConstraints.map(([m, p]) => [m, p])]);
}

/**
 * The operator's rule for Minswap legs: canceller, both receivers and both
 * receiver datums pinned to the vault, the pool fixed, `SwapExactIn` with a
 * specific amount and an expiry.
 */
export function minswapRule(vaultHash: string, vaultAddress: string, lpAsset: AssetClass): DataCheck {
  const receiver = bech32AddressData(vaultAddress);
  const receiverDatum = eodInlineDatum(RETURN_DATUM_HASH);
  return {
    kind: "constr",
    index: 0,
    fields: [
      equals(mConStr1([vaultHash])),
      equals(receiver),
      equals(receiverDatum),
      equals(receiver),
      equals(receiverDatum),
      equals(assetClassData(lpAsset)),
      { kind: "constr", index: 0, fields: [anything, { kind: "constr", index: 0, fields: [anything] }, anything, anything] },
      anything,
      { kind: "constr", index: 0, fields: [anything] },
    ],
  };
}

/** The operator's rule for Sundae legs: owner and destination pinned to the vault. */
export function sundaeRule(vaultHash: string, vaultAddress: string, config: string): DataCheck {
  return {
    kind: "constr",
    index: 0,
    fields: [
      equals(sundaeOwner(vaultHash)),
      equals(sundaeDestination(vaultAddress)),
      anything,
      anything,
      equals(config),
      anything,
      equals(mConStr0([])),
    ],
  };
}

// --- Settings -------------------------------------------------------------------

export type VaultSettings = {
  paused: boolean;
  agent: string;
  venues: { credential: Credential; venue: Venue }[];
  /** Policy id → asset names (hex); an empty list allows the whole policy. */
  allowedAssets: { policy: string; names: string[] }[];
  minProfitLovelace: bigint;
  minProfitToken: bigint;
  maxLegLovelace: bigint;
  maxLegToken: bigint;
  maxBatcherFee: bigint;
  maxWindowMs: bigint;
  withdrawWindowMs: bigint;
  periodMs: bigint;
  maxLossPerPeriod: bigint;
  depositCap: bigint;
  mgmtFeeBps: bigint;
  perfFeeBps: bigint;
  /** Bech32 address the fee shares go to. */
  feeRecipient: string;
};

/** `VaultSettingsDatum { settings }`: the Settings UTxO's `current` value. */
export function vaultSettingsData(s: VaultSettings): Data {
  const venues = new Map<Data, Data>(s.venues.map((v) => [credentialData(v.credential), venueData(v.venue)]));
  const allowed = new Map<Data, Data>(s.allowedAssets.map((a) => [a.policy, a.names]));
  return mConStr0([
    mConStr0([
      bool(s.paused),
      s.agent,
      venues,
      allowed,
      s.minProfitLovelace,
      s.minProfitToken,
      s.maxLegLovelace,
      s.maxLegToken,
      s.maxBatcherFee,
      s.maxWindowMs,
      s.withdrawWindowMs,
      s.periodMs,
      s.maxLossPerPeriod,
      s.depositCap,
      s.mgmtFeeBps,
      s.perfFeeBps,
      bech32AddressData(s.feeRecipient),
    ]),
  ]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  list?: PlutusJson[];
  map?: { k: PlutusJson; v: PlutusJson }[];
  int?: number | bigint;
  bytes?: string;
};

function int(v: PlutusJson | undefined): bigint {
  if (v?.int === undefined) throw new Error("Expected an integer in the vault datum");
  return BigInt(v.int);
}

/** The settings fields the builders need, read from a `VaultSettings` record. */
export type SettingsLimits = {
  paused: boolean;
  agent: string;
  minProfitLovelace: bigint;
  minProfitToken: bigint;
  maxLegLovelace: bigint;
  maxLegToken: bigint;
  maxBatcherFee: bigint;
  maxWindowMs: bigint;
  withdrawWindowMs: bigint;
  periodMs: bigint;
  maxLossPerPeriod: bigint;
  depositCap: bigint;
  mgmtFeeBps: bigint;
  perfFeeBps: bigint;
  feeRecipient: PlutusJson;
};

/** Reads `settings` from a Settings `current` value (`VaultSettingsDatum`). */
export function decodeSettingsLimits(current: PlutusJson): SettingsLimits {
  const f = current.fields?.[0]?.fields ?? [];
  if (f.length !== 17) throw new Error("Settings value is not a VaultSettings record");
  return {
    paused: Number(f[0]!.constructor) === 1,
    agent: f[1]!.bytes ?? "",
    minProfitLovelace: int(f[4]),
    minProfitToken: int(f[5]),
    maxLegLovelace: int(f[6]),
    maxLegToken: int(f[7]),
    maxBatcherFee: int(f[8]),
    maxWindowMs: int(f[9]),
    withdrawWindowMs: int(f[10]),
    periodMs: int(f[11]),
    maxLossPerPeriod: int(f[12]),
    depositCap: int(f[13]),
    mgmtFeeBps: int(f[14]),
    perfFeeBps: int(f[15]),
    feeRecipient: f[16]!,
  };
}

// --- State --------------------------------------------------------------------------

/** An open window. `priceNum / priceDen` is tUSD per lovelace. */
export type Window = {
  startLovelace: bigint;
  startToken: bigint;
  priceNum: bigint;
  priceDen: bigint;
  windowEnd: bigint;
};

export type VaultState = {
  shares: bigint;
  /** ORD outstanding; 0 means the books are closed. */
  pending: bigint;
  window: Window | null;
  periodEnd: bigint;
  periodLoss: bigint;
  haltedUntil: bigint;
  tradeAfter: bigint;
  hwm: bigint;
  lastFeeTime: bigint;
};

export const INITIAL_STATE: VaultState = {
  shares: 0n,
  pending: 0n,
  window: null,
  periodEnd: 0n,
  periodLoss: 0n,
  haltedUntil: 0n,
  tradeAfter: 0n,
  hwm: 0n,
  lastFeeTime: 0n,
};

export function windowData(w: Window): Data {
  return mConStr0([w.startLovelace, w.startToken, w.priceNum, w.priceDen, w.windowEnd]);
}

export function vaultStateData(s: VaultState): Data {
  return mConStr0([
    s.shares,
    s.pending,
    option(s.window ? windowData(s.window) : null),
    s.periodEnd,
    s.periodLoss,
    s.haltedUntil,
    s.tradeAfter,
    s.hwm,
    s.lastFeeTime,
  ]);
}

export function decodeVaultState(datumCbor: string): VaultState {
  const f = deserializeDatum<PlutusJson>(datumCbor).fields ?? [];
  if (f.length !== 9) throw new Error("Not a VaultState datum");
  const w = Number(f[2]!.constructor) === 0 ? f[2]!.fields![0]!.fields! : null;
  return {
    shares: int(f[0]),
    pending: int(f[1]),
    window: w
      ? { startLovelace: int(w[0]), startToken: int(w[1]), priceNum: int(w[2]), priceDen: int(w[3]), windowEnd: int(w[4]) }
      : null,
    periodEnd: int(f[3]),
    periodLoss: int(f[4]),
    haltedUntil: int(f[5]),
    tradeAfter: int(f[6]),
    hwm: int(f[7]),
    lastFeeTime: int(f[8]),
  };
}

/** `VaultAction`, the spend redeemer of every vault UTxO. */
export const vaultAction = {
  deposit: (): Data => mConStr(0, []),
  withdraw: (): Data => mConStr(1, []),
  arbitrage: (): Data => mConStr(2, []),
  open: (): Data => mConStr(3, []),
  cancel: (): Data => mConStr(4, []),
  merge: (): Data => mConStr(5, []),
  chargeFees: (): Data => mConStr(6, []),
};

/** `VaultMint`, the mint redeemer of the vault policy. */
export const vaultMint = {
  init: (): Data => mConStr0([]),
  byState: (): Data => mConStr1([]),
};

// --- Order book (feature 1 venue) ------------------------------------------------

export type OrderDatum = {
  owner: Credential;
  assetA: AssetClass;
  assetB: AssetClass;
  askNum: bigint;
  askDen: bigint;
  bidNum: bigint;
  bidDen: bigint;
  prevInput: SeedUtxo | null;
};

export function orderDatumData(d: OrderDatum): Data {
  return mConStr0([
    credentialData(d.owner),
    assetClassData(d.assetA),
    assetClassData(d.assetB),
    d.askNum,
    d.askDen,
    d.bidNum,
    d.bidDen,
    option(d.prevInput ? outRefData(d.prevInput) : null),
  ]);
}

export const orderAction = {
  fill: (): Data => mConStr0([]),
  close: (): Data => mConStr1([]),
};

// --- Feature 2 legs (lib/handoff/dex.ak) ---------------------------------------

/** What one leg offers, its minimum receive, its batcher fee or tip, its expiry. */
export type LegTerms = {
  offerLovelace: bigint;
  offerToken: bigint;
  receiveLovelace: bigint;
  receiveToken: bigint;
  fee: bigint;
  expiry: bigint | null;
};

function eodInlineDatum(hash: string): Data {
  return { alternative: 2, fields: [hash] };
}

/** A Minswap V2 `SwapExactIn` order with the vault as canceller and receiver. */
export type MinswapLeg = {
  lpAsset: AssetClass;
  /** ADA in, tUSD out (Minswap sorts ADA first). */
  adaIn: boolean;
  amount: bigint;
  minimumReceive: bigint;
  batcherFee: bigint;
  expiry: bigint;
  maxTip: bigint;
  killable: boolean;
};

/**
 * `MinswapOrderDatum` for a leg. `canceller` and `receiver` default to the
 * vault; the tests override them.
 */
export function minswapLegDatum(
  leg: MinswapLeg,
  vaultHash: string,
  vaultAddress: string,
  over: { canceller?: Data; receiver?: Data } = {},
): Data {
  const receiver = over.receiver ?? bech32AddressData(vaultAddress);
  const receiverDatum = eodInlineDatum(RETURN_DATUM_HASH);
  return mConStr0([
    over.canceller ?? mConStr1([vaultHash]),
    receiver,
    receiverDatum,
    receiver,
    receiverDatum,
    assetClassData(leg.lpAsset),
    mConStr0([bool(leg.adaIn), mConStr0([leg.amount]), leg.minimumReceive, bool(leg.killable)]),
    leg.batcherFee,
    mConStr0([[leg.expiry, leg.maxTip]]),
  ]);
}

export function minswapLegTerms(leg: MinswapLeg): LegTerms {
  const fee = leg.batcherFee > leg.maxTip ? leg.batcherFee : leg.maxTip;
  return leg.adaIn
    ? { offerLovelace: leg.amount, offerToken: 0n, receiveLovelace: 0n, receiveToken: leg.minimumReceive, fee, expiry: leg.expiry }
    : { offerLovelace: 0n, offerToken: leg.amount, receiveLovelace: leg.minimumReceive, receiveToken: 0n, fee, expiry: leg.expiry };
}

/** Sundae's `MultisigScript.Script`, satisfied by a withdrawal from that credential. */
export function sundaeOwner(hash: string): Data {
  return { alternative: 6, fields: [hash] };
}

export function sundaeDestination(vaultAddress: string): Data {
  return mConStr0([bech32AddressData(vaultAddress), mConStr0([RETURN_DATUM])]);
}

/** A SundaeSwap swap order (the "v4" layout observed on preprod). */
export type SundaeLeg = {
  offer: AssetClass;
  amount: bigint;
  receive: AssetClass;
  minimumReceive: bigint;
  budget: bigint;
  config: string;
  swapModule: string;
  otherConstraints: [string, Data][];
};

export function sundaeLegDatum(leg: SundaeLeg, vaultHash: string, vaultAddress: string): Data {
  const swap: Data = {
    alternative: 2,
    fields: [[[assetClassData(leg.offer), leg.amount]], [[assetClassData(leg.receive), leg.minimumReceive]]],
  };
  return mConStr0([
    sundaeOwner(vaultHash),
    sundaeDestination(vaultAddress),
    leg.budget,
    leg.budget,
    leg.config,
    [[leg.swapModule, swap], ...leg.otherConstraints.map(([m, p]): Data => [m, p])],
    mConStr0([]),
  ]);
}

export function sundaeLegTerms(leg: SundaeLeg): LegTerms {
  const adaIn = leg.offer.policy === "";
  return adaIn
    ? { offerLovelace: leg.amount, offerToken: 0n, receiveLovelace: 0n, receiveToken: leg.minimumReceive, fee: leg.budget, expiry: null }
    : { offerLovelace: 0n, offerToken: leg.amount, receiveLovelace: leg.minimumReceive, receiveToken: 0n, fee: leg.budget, expiry: null };
}

// --- Scripts ------------------------------------------------------------------

export type VaultParams = {
  settingsPolicy: string;
  settingsName: string;
  tokenPolicy: string;
  tokenName: string;
  seed: SeedUtxo;
};

export type VaultScripts = {
  vaultScript: string;
  /** The vault's spending hash, token policy id and stake credential. */
  vaultHash: string;
  vaultAddress: string;
  orderBookScript: string;
  orderBookHash: string;
  orderBookAddress: string;
  threadUnit: string;
  shareUnit: string;
  ordUnit: string;
};

function compiled(suffix: string): string {
  if (bundledBlueprint === null) {
    throw new Error("No blueprint bundled: run `just build` first.");
  }
  return findValidator(bundledBlueprint, suffix);
}

/** Apply the vault's parameters and derive its hash, addresses and units. */
export function vaultScripts(p: VaultParams, networkId: 0 | 1): VaultScripts {
  const vaultScript = applyParamsToScript(
    compiled("vault.spend"),
    [
      builtinByteString(p.settingsPolicy),
      builtinByteString(p.settingsName),
      builtinByteString(p.tokenPolicy),
      builtinByteString(p.tokenName),
      outputReference(p.seed.txHash, p.seed.outputIndex),
    ],
    "JSON",
  );
  const orderBookScript = applyParamsToScript(compiled("order_book.spend"), []);
  const vaultHash = resolveScriptHash(vaultScript, LANGUAGE_VERSION);
  const orderBookHash = resolveScriptHash(orderBookScript, LANGUAGE_VERSION);
  const address = (code: string) =>
    serializePlutusScript({ code, version: LANGUAGE_VERSION }, undefined, networkId).address;
  return {
    vaultScript,
    vaultHash,
    vaultAddress: address(vaultScript),
    orderBookScript,
    orderBookHash,
    orderBookAddress: address(orderBookScript),
    threadUnit: vaultHash + THREAD_NAME,
    shareUnit: vaultHash + SHARE_NAME,
    ordUnit: vaultHash + ORD_NAME,
  };
}

// --- Arithmetic (mirrors lib/handoff/vault_logic.ak) --------------------------

/** Plutus `divideInteger`: rounds toward negative infinity, unlike BigInt `/`. */
export function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? q - 1n : q;
}

export type Reserves = { a: bigint; u: bigint };

/**
 * Most shares a deposit of `(da, du)` may mint into a pool with `shares`
 * outstanding. Rounds down, so the vault never gives away value.
 */
export function depositShares(shares: bigint, r: Reserves, da: bigint, du: bigint): bigint {
  if (shares === 0n) return da;
  const byA = (da * shares) / r.a;
  if (r.u === 0n) return byA;
  const byU = (du * shares) / r.u;
  return byA < byU ? byA : byU;
}

/** Most a holder of `burn` shares may take out. Rounds down. */
export function withdrawAmounts(shares: bigint, r: Reserves, burn: bigint): Reserves {
  return { a: (burn * r.a) / shares, u: (burn * r.u) / shares };
}

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/** Growth per share: `isqrt(a * u) * 1e6 / shares`, 0 when a side is empty. */
export function growth(shares: bigint, r: Reserves): bigint {
  if (shares <= 0n || r.a <= 0n || r.u <= 0n) return 0n;
  return (isqrt(r.a * r.u) * GROWTH_SCALE) / shares;
}

export function feeShares(
  shares: bigint,
  r: Reserves,
  elapsedMs: bigint,
  hwm: bigint,
  mgmtBps: bigint,
  perfBps: bigint,
): { mgmt: bigint; perf: bigint; hwm: bigint } {
  const mgmt = floorDiv(shares * mgmtBps * elapsedMs, BPS * YEAR_MS);
  const g = growth(shares, r);
  if (hwm > 0n && g > hwm && perfBps > 0n && perfBps < BPS) {
    const pNum = perfBps * (g - hwm);
    const pDen = BPS * g;
    return { mgmt, perf: (shares * pNum) / (pDen - pNum), hwm: g };
  }
  return { mgmt, perf: 0n, hwm: hwm > g ? hwm : g };
}

/** The fixed `[start, end)` period containing `t`: its end. */
export function periodEnd(t: bigint, periodMs: bigint): bigint {
  return (floorDiv(t, periodMs) + 1n) * periodMs;
}

/** Totals over a window's legs, as `open_book` adds them up. */
export type Book = {
  legs: number;
  heldLovelace: bigint;
  heldToken: bigint;
  /** Per asset, what the legs return at their limits less what they take. */
  netLovelace: bigint;
  netToken: bigint;
  /** Mediant of the legs' limit prices, tUSD per lovelace. */
  priceNum: bigint;
  priceDen: bigint;
};

export function openBook(legs: { terms: LegTerms; lovelace: bigint; token: bigint }[]): Book {
  const book: Book = { legs: 0, heldLovelace: 0n, heldToken: 0n, netLovelace: 0n, netToken: 0n, priceNum: 0n, priceDen: 0n };
  for (const { terms: t, lovelace, token } of legs) {
    book.legs += 1;
    book.heldLovelace += lovelace;
    book.heldToken += token;
    book.netLovelace += t.receiveLovelace - t.offerLovelace - t.fee;
    book.netToken += t.receiveToken - t.offerToken;
    book.priceNum += t.offerToken + t.receiveToken;
    book.priceDen += t.offerLovelace + t.receiveLovelace;
  }
  return book;
}

/** A window's result in lovelace at its reference price, rounded down. */
export function windowResult(w: Window, a2: bigint, u2: bigint): bigint {
  return floorDiv((a2 - w.startLovelace) * w.priceNum + (u2 - w.startToken) * w.priceDen, w.priceNum);
}

/**
 * The state after the books close in a transaction valid in `[t0, t1]`, with
 * the state output holding `a2` lovelace and `u2` tUSD.
 */
export function closeBooks(
  s: VaultState,
  limits: Pick<SettingsLimits, "periodMs" | "maxLossPerPeriod" | "withdrawWindowMs">,
  a2: bigint,
  u2: bigint,
  t1: bigint,
): VaultState {
  if (!s.window) throw new Error("The books are not open");
  const result = windowResult(s.window, a2, u2);
  const loss = result < 0n ? -result : 0n;
  const pEnd = periodEnd(t1, limits.periodMs);
  // A period earlier than the stored one is charged to the stored one.
  const [pe, pl] = pEnd > s.periodEnd ? [pEnd, loss] : [s.periodEnd, s.periodLoss + loss];
  return {
    ...s,
    pending: 0n,
    window: null,
    periodEnd: pe,
    periodLoss: pl,
    haltedUntil: pl > limits.maxLossPerPeriod ? pe : s.haltedUntil,
    tradeAfter: t1 + limits.withdrawWindowMs,
  };
}
