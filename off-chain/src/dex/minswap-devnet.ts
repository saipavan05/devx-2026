import { readFileSync } from "node:fs";

import {
  applyParamsToScript,
  type BuiltTx,
  certificate,
  type Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr0,
  mConStr1,
  mConStr2,
  mint,
  type NativeScript,
  type NetworkInput,
  output,
  referenceInput,
  resolveDataHash,
  resolveScriptHash,
  serializeAddressObj,
  serializeNativeScript,
  serializePlutusScript,
  serializeRewardAddress,
  spend,
  stringToHex,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
  withdrawal,
} from "@meshsdk/core";
import { sha3_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import type { GiftCardProvider } from "../contract.js";
import type { LegSpend } from "../handoff.js";
import { chainTime } from "../settings.js";

// A private deployment of Minswap DEX V2 (github.com/minswap/minswap-dex-v2,
// by Minswap Labs) for a local devnet, with one key as admin and sole batcher.
// The scripts are the upstream blueprint, unchanged, in vendor/minswap-v2.
// Every check below mirrors the Aiken sources; see docs/minswap-devnet.md.

const VERSION = "V2" as const;
const MAX_INT64 = 9_223_372_036_854_775_807n;
export const MIN_POOL_ADA = 4_500_000n;
const FEE_DENOMINATOR = 10_000n;
const BURNT_LIQUIDITY = 10n;
const FACTORY_HEAD = "00";
const FACTORY_TAIL = "ff".repeat(32) + "00";
export const FACTORY_NFT = stringToHex("MSF");
export const POOL_NFT = stringToHex("MSP");
export const GLOBAL_SETTING_NFT = stringToHex("MSGS");
/** A batch transaction's validity window; the validator allows at most 10 minutes. */
const BATCH_WINDOW_MS = 120_000;

export type DexContext = { provider: GiftCardProvider; network: NetworkInput; networkId: 0 | 1 };
export type OutRef = { txHash: string; outputIndex: number };
/** An asset: `policy` and `name` in hex, both empty for ADA. */
export type Asset = { policy: string; name: string };
export const ADA: Asset = { policy: "", name: "" };
const unitOf = (a: Asset) => (a.policy === "" ? "lovelace" : a.policy + a.name);

// --- Blueprint and script derivation ------------------------------------------

type Blueprint = { validators: { title: string; compiledCode: string }[] };
let blueprint: Blueprint | undefined;
function compiled(title: string): string {
  blueprint ??= JSON.parse(
    readFileSync(new URL("../../vendor/minswap-v2/plutus.json", import.meta.url), "utf8"),
  ) as Blueprint;
  const v = blueprint.validators.find((x) => x.title === title);
  if (!v) throw new Error(`Minswap blueprint has no ${title}`);
  return v.compiledCode;
}

/** `Inline(ScriptCredential(hash))`, a V2 `StakeCredential`. */
const inlineScriptCred = (hash: string): Data => mConStr0([mConStr1([hash])]);

export type MinswapScripts = {
  authen: string;
  authenPolicy: string;
  pool: string;
  poolHash: string;
  poolAddress: string;
  batching: string;
  batchingHash: string;
  expiredCancel: string;
  expiredCancelHash: string;
  order: string;
  orderHash: string;
  orderAddress: string;
  factory: string;
  factoryHash: string;
  factoryAddress: string;
  globalSettingAddress: string;
};

/**
 * Apply the parameters in the order upstream's `src/script.ts` does. The pool
 * address has no stake part on the devnet; the factory pins it exactly.
 */
export function minswapScripts(seed: OutRef, networkId: 0 | 1): MinswapScripts {
  const addr = (code: string) => serializePlutusScript({ code, version: VERSION }, undefined, networkId).address;
  const hash = (code: string) => resolveScriptHash(code, VERSION);
  const authen = applyParamsToScript(compiled("authen_minting_policy.validate_authen"), [
    mConStr0([mConStr0([seed.txHash]), BigInt(seed.outputIndex)]),
  ]);
  const authenPolicy = hash(authen);
  const pool = applyParamsToScript(compiled("pool_validator.validate_pool"), [authenPolicy]);
  const poolHash = hash(pool);
  const batching = applyParamsToScript(compiled("pool_validator.validate_pool_batching"), [
    authenPolicy,
    mConStr1([poolHash]),
  ]);
  const batchingHash = hash(batching);
  const expiredCancel = applyParamsToScript(compiled("order_validator.validate_expired_order_cancel"), []);
  const expiredCancelHash = hash(expiredCancel);
  const order = applyParamsToScript(compiled("order_validator.validate_order"), [
    inlineScriptCred(batchingHash),
    inlineScriptCred(expiredCancelHash),
  ]);
  const factory = applyParamsToScript(compiled("factory_validator.validate_factory"), [
    authenPolicy,
    addressData({ kind: "script", hash: poolHash }),
    inlineScriptCred(batchingHash),
  ]);
  return {
    authen,
    authenPolicy,
    pool,
    poolHash,
    poolAddress: addr(pool),
    batching,
    batchingHash,
    expiredCancel,
    expiredCancelHash,
    order,
    orderHash: hash(order),
    orderAddress: addr(order),
    factory,
    factoryHash: hash(factory),
    factoryAddress: addr(factory),
    globalSettingAddress: addr(authen),
  };
}

// --- Plutus data -----------------------------------------------------------------

export type Credential = { kind: "key" | "script"; hash: string };
const credData = (c: Credential): Data => (c.kind === "key" ? mConStr0([c.hash]) : mConStr1([c.hash]));

/** A V2 `Address`; `stake` is an inline credential or none. */
export function addressData(payment: Credential, stake?: Credential): Data {
  return mConStr0([credData(payment), stake ? mConStr0([mConStr0([credData(stake)])]) : mConStr1([])]);
}

/** `addressData` of a bech32 address (base or enterprise). */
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

const assetData = (a: Asset): Data => mConStr0([a.policy, a.name]);
const bool = (b: boolean): Data => (b ? mConStr1([]) : mConStr0([]));
const sig = (keyHash: string): Data => mConStr0([keyHash]); // PAMSignature / OAMSignature

/** `sha3_256(sha3_256(A) ‖ sha3_256(B))`, as `utils.compute_lp_asset_name`. */
export function lpAssetName(a: Asset, b: Asset): string {
  const h = (hex: string) => sha3_256(hexToBytes(hex));
  const ia = h(a.policy + a.name);
  const ib = h(b.policy + b.name);
  return bytesToHex(sha3_256(new Uint8Array([...ia, ...ib])));
}

/** True when `a` sorts before `b`, as `utils.sorted_asset`. */
export function sortedAssets(a: Asset, b: Asset): boolean {
  return a.policy === b.policy ? a.name < b.name : a.policy < b.policy;
}

/** `ExtraOrderDatum` for a receiver: none, or a datum held inline (only its hash is in the order). */
export type ReceiverDatum = { kind: "none" } | { kind: "inline"; data: Data };
const datumHash = (d: Data) => resolveDataHash(d);
function extraDatumData(d: ReceiverDatum): Data {
  return d.kind === "none" ? mConStr0([]) : mConStr2([datumHash(d.data)]);
}

export type SwapOrder = {
  /** Who may cancel with a signature (`OAMSignature`). */
  canceller: string;
  receiver: string;
  receiverDatum: ReceiverDatum;
  refundReceiver: string;
  refundReceiverDatum: ReceiverDatum;
  lpName: string;
  aToB: boolean;
  amountIn: bigint;
  minimumReceive: bigint;
  killable: boolean;
  maxBatcherFee: bigint;
  /** POSIX ms and the most lovelace a canceller may take once it has passed. */
  expiry?: { time: bigint; maxTip: bigint };
};

export function orderDatumData(o: SwapOrder, authenPolicy: string): Data {
  return mConStr0([
    sig(o.canceller),
    bech32AddressData(o.refundReceiver),
    extraDatumData(o.refundReceiverDatum),
    bech32AddressData(o.receiver),
    extraDatumData(o.receiverDatum),
    assetData({ policy: authenPolicy, name: o.lpName }),
    // SwapExactIn { a_to_b_direction, SAOSpecificAmount(amount), minimum_receive, killable }
    mConStr0([bool(o.aToB), mConStr0([o.amountIn]), o.minimumReceive, bool(o.killable)]),
    o.maxBatcherFee,
    o.expiry ? mConStr0([[o.expiry.time, o.expiry.maxTip]]) : mConStr1([]),
  ]);
}

export type PoolState = {
  assetA: Asset;
  assetB: Asset;
  totalLiquidity: bigint;
  reserveA: bigint;
  reserveB: bigint;
  feeNumerator: bigint;
};

function poolDatumData(p: PoolState, batchingHash: string): Data {
  return mConStr0([
    inlineScriptCred(batchingHash),
    assetData(p.assetA),
    assetData(p.assetB),
    p.totalLiquidity,
    p.reserveA,
    p.reserveB,
    p.feeNumerator,
    p.feeNumerator,
    mConStr1([]), // fee_sharing_numerator_opt: None
    bool(false), // allow_dynamic_fee
  ]);
}

// --- Maths (lib/amm_dex_v2/math.ak) -------------------------------------------------

/** `math.calculate_sqrt`: Newton's method from x / 2 + 1, rounded down. */
export function isqrt(x: bigint): bigint {
  if (x < 0n) throw new Error("negative");
  if (x < 3n) return x === 0n ? 0n : 1n;
  let i1 = x;
  let i2 = x / 2n + 1n;
  while (i2 < i1) {
    i1 = i2;
    i2 = (x / i2 + i2) / 2n;
  }
  return i1;
}

/** `math.calculate_initial_liquidity`: sqrt(a·b), rounded up. */
export function initialLiquidity(a: bigint, b: bigint): bigint {
  const p = a * b;
  const s = isqrt(p);
  return s * s < p ? s + 1n : s;
}

/** `math.calculate_amount_out`. */
export function amountOut(reserveIn: bigint, reserveOut: bigint, amountIn: bigint, feeNumerator: bigint): bigint {
  const inWithFee = (FEE_DENOMINATOR - feeNumerator) * amountIn;
  return (inWithFee * reserveOut) / (FEE_DENOMINATOR * reserveIn + inWithFee);
}

// --- Chain reads -------------------------------------------------------------------

type J = { constructor?: number | bigint; fields?: J[]; list?: J[]; int?: number | bigint; bytes?: string };
const qty = (u: UTxO, unit: string) => BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");

function valueOf(u: UTxO): Record<string, bigint> {
  const v: Record<string, bigint> = {};
  for (const a of u.output.amount) v[a.unit] = (v[a.unit] ?? 0n) + BigInt(a.quantity);
  return v;
}

function decodeAsset(j: J): Asset {
  return { policy: j.fields![0]!.bytes!, name: j.fields![1]!.bytes! };
}

export function decodePool(u: UTxO): PoolState {
  const f = deserializeDatum<J>(u.output.plutusData!).fields!;
  return {
    assetA: decodeAsset(f[1]!),
    assetB: decodeAsset(f[2]!),
    totalLiquidity: BigInt(f[3]!.int!),
    reserveA: BigInt(f[4]!.int!),
    reserveB: BigInt(f[5]!.int!),
    feeNumerator: BigInt(f[6]!.int!),
  };
}

type DecodedOrder = {
  receiver: J;
  receiverDatum: { kind: number; hash?: string };
  refundReceiver: J;
  refundDatum: { kind: number; hash?: string };
  lp: Asset;
  aToB: boolean;
  amountIn: bigint;
  minimumReceive: bigint;
  maxBatcherFee: bigint;
  expiry?: { time: bigint; maxTip: bigint };
};

function decodeOrder(u: UTxO): DecodedOrder {
  const f = deserializeDatum<J>(u.output.plutusData!).fields!;
  const extra = (j: J) => ({ kind: Number(j.constructor), hash: j.fields?.[0]?.bytes });
  const step = f[6]!;
  if (Number(step.constructor) !== 0) throw new Error("Only SwapExactIn orders are supported");
  const amountOpt = step.fields![1]!;
  if (Number(amountOpt.constructor) !== 0) throw new Error("Only SAOSpecificAmount is supported");
  const exp = f[8]!;
  const pair = Number(exp.constructor) === 0 ? exp.fields![0]!.list! : undefined;
  return {
    refundReceiver: f[1]!,
    refundDatum: extra(f[2]!),
    receiver: f[3]!,
    receiverDatum: extra(f[4]!),
    lp: decodeAsset(f[5]!),
    aToB: Number(step.fields![0]!.constructor) === 1,
    amountIn: BigInt(amountOpt.fields![0]!.int!),
    minimumReceive: BigInt(step.fields![2]!.int!),
    maxBatcherFee: BigInt(f[7]!.int!),
    expiry: pair ? { time: BigInt(pair[0]!.int!), maxTip: BigInt(pair[1]!.int!) } : undefined,
  };
}

// --- Deployment ---------------------------------------------------------------------

/** Where a deployment's reference scripts live, plus what derives its scripts. */
export type MinswapDeployment = {
  seed: OutRef;
  /** Admin and sole whitelisted batcher. */
  batcherKeyHash: string;
  refs: { pool: OutRef; order: OutRef; batching: OutRef; expiredCancel: OutRef };
};

/** Never-spendable native script (`any []`) that holds the reference scripts. */
const LOCKED: NativeScript = { type: "any", scripts: [] };

/** Sign, submit and wait until the provider lists the transaction's outputs. */
export async function submitAndWait(provider: GiftCardProvider, built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  for (let i = 0; i < 90; i++) {
    try {
      if ((await provider.fetchUTxOs(built.txHash)).length > 0) return built.txHash;
    } catch {
      // not indexed yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`tx ${built.txHash} was not confirmed in time`);
}

export class MinswapDevnet {
  readonly scripts: MinswapScripts;

  constructor(
    private readonly ctx: DexContext,
    readonly deployment: MinswapDeployment,
  ) {
    this.scripts = minswapScripts(deployment.seed, ctx.networkId);
  }

  private get builder() {
    return new TxBuilder({ network: this.ctx.network, provider: this.ctx.provider });
  }

  /**
   * Deploy and submit, paid and signed by `admin`, whose key becomes admin and
   * sole batcher: DexInitialization, reference scripts (two transactions),
   * stake registration of the two withdrawal scripts.
   */
  static async deploy(ctx: DexContext, admin: TxWallet): Promise<MinswapDevnet> {
    const builder = new TxBuilder({ network: ctx.network, provider: ctx.provider });
    const { utxos, changeAddress } = await builder.readPayer(admin);
    const seed = utxos.find((u) => Object.keys(u.value).length === 1) ?? utxos[0];
    if (!seed) throw new Error("Admin wallet has no UTxO");
    const keyHash = deserializeAddress(changeAddress).pubKeyHash;
    const s = minswapScripts({ txHash: seed.txHash, outputIndex: seed.outputIndex }, ctx.networkId);
    const me = sig(keyHash);

    const init = await builder.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({
          script: { code: s.authen, version: VERSION },
          redeemer: { data: mConStr0([]) }, // DexInitialization
          assets: { [FACTORY_NFT]: 1n, [GLOBAL_SETTING_NFT]: 1n },
        }),
        output({
          address: s.factoryAddress,
          value: { lovelace: 2_000_000n, [s.authenPolicy + FACTORY_NFT]: 1n },
          datum: { type: "inline", data: mConStr0([FACTORY_HEAD, FACTORY_TAIL]) },
        }),
        output({
          address: s.globalSettingAddress,
          value: { lovelace: 3_000_000n, [s.authenPolicy + GLOBAL_SETTING_NFT]: 1n },
          // batchers, pool_fee_updater, fee_sharing_taker, pool_stake_key_updater, pool_dynamic_fee_updater, admin
          datum: { type: "inline", data: mConStr0([[me], me, me, me, me, me]) },
        }),
      ],
      { payer: admin },
    );
    await submitAndWait(ctx.provider, init);

    const locked = serializeNativeScript(LOCKED, undefined, ctx.networkId).address;
    const ref = (code: string, label: string) =>
      output({ address: locked, value: {}, scriptRef: { code, version: VERSION }, label });
    const refsA = await builder.build([ref(s.batching, "batching")], { payer: admin });
    await submitAndWait(ctx.provider, refsA);
    const refsB = await builder.build(
      [ref(s.pool, "pool"), ref(s.order, "order"), ref(s.expiredCancel, "expiredCancel")],
      { payer: admin },
    );
    await submitAndWait(ctx.provider, refsB);
    const at = (b: BuiltTx, label: string): OutRef => {
      const o = b.outputs.find((x) => x.label === label)!;
      return { txHash: b.txHash, outputIndex: o.outputIndex };
    };

    // Plutus V2 scripts cannot witness a Conway certificate, so register with
    // the legacy certificate, which needs no witness.
    const register = async (hash: string) =>
      submitAndWait(
        ctx.provider,
        await builder.build(
          [certificate.legacyStakeRegistration({ stake: serializeRewardAddress(hash, true, ctx.networkId) })],
          { payer: admin },
        ),
      );
    await register(s.batchingHash);
    // The expired-cancel script has no parameters, so its credential is shared
    // by every deployment on the chain: after the first, the ledger refuses a
    // second registration, which leaves it registered as needed.
    await register(s.expiredCancelHash).catch(() => undefined);

    return new MinswapDevnet(ctx, {
      seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
      batcherKeyHash: keyHash,
      refs: {
        batching: at(refsA, "batching"),
        pool: at(refsB, "pool"),
        order: at(refsB, "order"),
        expiredCancel: at(refsB, "expiredCancel"),
      },
    });
  }

  private async utxoAt(ref: OutRef): Promise<UTxO> {
    const u = (await this.ctx.provider.fetchUTxOs(ref.txHash, ref.outputIndex))[0];
    if (!u) throw new Error(`UTxO ${ref.txHash}#${ref.outputIndex} not found`);
    return u;
  }

  async globalSetting(): Promise<UTxO> {
    const unit = this.scripts.authenPolicy + GLOBAL_SETTING_NFT;
    const u = (await this.ctx.provider.fetchAddressUTxOs(this.scripts.globalSettingAddress)).find((x) => qty(x, unit) === 1n);
    if (!u) throw new Error("Global setting UTxO not found");
    return u;
  }

  /** The factory element whose (head, tail) brackets `lp`. */
  private async factoryFor(lp: string): Promise<{ utxo: UTxO; head: string; tail: string }> {
    const unit = this.scripts.authenPolicy + FACTORY_NFT;
    for (const u of await this.ctx.provider.fetchAddressUTxOs(this.scripts.factoryAddress)) {
      if (qty(u, unit) !== 1n || !u.output.plutusData) continue;
      const [h, t] = deserializeDatum<J>(u.output.plutusData).fields!;
      const head = h!.bytes!;
      const tail = t!.bytes!;
      if (head < lp && lp < tail) return { utxo: u, head, tail };
    }
    throw new Error("No factory element for this pair (pool exists already?)");
  }

  lpName(assetB: Asset, assetA: Asset = ADA): string {
    return lpAssetName(assetA, assetB);
  }

  async fetchPool(assetB: Asset, assetA: Asset = ADA): Promise<{ utxo: UTxO; state: PoolState }> {
    const nft = this.scripts.authenPolicy + POOL_NFT;
    const lpUnit = this.scripts.authenPolicy + this.lpName(assetB, assetA);
    const u = (await this.ctx.provider.fetchAddressUTxOs(this.scripts.poolAddress)).find(
      (x) => qty(x, nft) === 1n && qty(x, lpUnit) > 0n,
    );
    if (!u) throw new Error("Pool not found");
    return { utxo: u, state: decodePool(u) };
  }

  /**
   * Create an ADA / `assetB` pool (or any sorted pair) with `amountA` and
   * `amountB` in reserve; `feeNumerator` in 1/10 000 (5..2 000). The creator
   * receives L - 10 LP tokens as change.
   */
  async createPool(
    wallet: TxWallet,
    p: { assetB: Asset; amountA: bigint; amountB: bigint; feeNumerator: bigint; assetA?: Asset },
  ): Promise<BuiltTx> {
    const assetA = p.assetA ?? ADA;
    if (!sortedAssets(assetA, p.assetB)) throw new Error("Assets must be sorted (A < B)");
    const s = this.scripts;
    const lp = lpAssetName(assetA, p.assetB);
    const factory = await this.factoryFor(lp);
    const liquidity = initialLiquidity(p.amountA, p.amountB);
    const poolValue: Record<string, bigint> = {
      lovelace: MIN_POOL_ADA + (assetA.policy === "" ? p.amountA : 0n),
      [unitOf(p.assetB)]: p.amountB,
      [s.authenPolicy + lp]: MAX_INT64 - (liquidity - BURNT_LIQUIDITY),
      [s.authenPolicy + POOL_NFT]: 1n,
    };
    if (assetA.policy !== "") poolValue[unitOf(assetA)] = p.amountA;
    const factoryNft = { [s.authenPolicy + FACTORY_NFT]: 1n };
    const state: PoolState = {
      assetA,
      assetB: p.assetB,
      totalLiquidity: liquidity,
      reserveA: p.amountA,
      reserveB: p.amountB,
      feeNumerator: p.feeNumerator,
    };
    return this.builder.build(
      [
        spend.plutus({
          utxo: factory.utxo,
          script: { code: s.factory, version: VERSION },
          redeemer: { data: mConStr0([assetData(assetA), assetData(p.assetB)]) },
          datum: "inline",
        }),
        mint.plutus({
          script: { code: s.authen, version: VERSION },
          redeemer: { data: mConStr1([]) }, // CreatePool
          assets: { [FACTORY_NFT]: 1n, [POOL_NFT]: 1n, [lp]: MAX_INT64 },
        }),
        output({
          address: s.factoryAddress,
          value: { lovelace: 2_000_000n, ...factoryNft },
          datum: { type: "inline", data: mConStr0([factory.head, lp]) },
        }),
        output({
          address: s.factoryAddress,
          value: { lovelace: 2_000_000n, ...factoryNft },
          datum: { type: "inline", data: mConStr0([lp, factory.tail]) },
        }),
        output({ address: s.poolAddress, value: poolValue, datum: { type: "inline", data: poolDatumData(state, s.batchingHash) } }),
      ],
      { payer: wallet },
    );
  }

  /**
   * Place a SwapExactIn order. The order holds `amountIn` of the sold asset,
   * `maxBatcherFee` and `deposit` lovelace (min-ADA for the receiver's output),
   * and `extraAssets`, which travel to the receiver untouched.
   */
  async placeSwapOrder(
    wallet: TxWallet,
    o: {
      assetB: Asset;
      assetA?: Asset;
      aToB: boolean;
      amountIn: bigint;
      minimumReceive: bigint;
      receiver?: string;
      receiverDatum?: ReceiverDatum;
      refundReceiver?: string;
      refundReceiverDatum?: ReceiverDatum;
      extraAssets?: Record<string, bigint>;
      expiry?: { time: number | bigint; maxTip: bigint };
      killable?: boolean;
      maxBatcherFee?: bigint;
      deposit?: bigint;
    },
  ): Promise<{ built: BuiltTx; order: SwapOrder; datum: Data }> {
    const { changeAddress } = await this.builder.readPayer(wallet);
    const assetA = o.assetA ?? ADA;
    const receiver = o.receiver ?? changeAddress;
    const receiverDatum = o.receiverDatum ?? { kind: "none" };
    const order: SwapOrder = {
      canceller: deserializeAddress(changeAddress).pubKeyHash,
      receiver,
      receiverDatum,
      refundReceiver: o.refundReceiver ?? receiver,
      refundReceiverDatum: o.refundReceiverDatum ?? (o.refundReceiver ? { kind: "none" } : receiverDatum),
      lpName: lpAssetName(assetA, o.assetB),
      aToB: o.aToB,
      amountIn: o.amountIn,
      minimumReceive: o.minimumReceive,
      killable: o.killable ?? false,
      maxBatcherFee: o.maxBatcherFee ?? 2_000_000n,
      expiry: o.expiry ? { time: BigInt(o.expiry.time), maxTip: o.expiry.maxTip } : undefined,
    };
    const sold = o.aToB ? assetA : o.assetB;
    const value: Record<string, bigint> = { ...(o.extraAssets ?? {}) };
    value.lovelace = (value.lovelace ?? 0n) + order.maxBatcherFee + (o.deposit ?? 2_000_000n);
    value[unitOf(sold)] = (value[unitOf(sold)] ?? 0n) + o.amountIn;
    const datum = orderDatumData(order, this.scripts.authenPolicy);
    const built = await this.builder.build(
      [output({ address: this.scripts.orderAddress, value, datum: { type: "inline", data: datum }, label: "order" })],
      { payer: wallet },
    );
    return { built, order, datum };
  }

  async fetchOrder(ref: OutRef): Promise<UTxO> {
    return this.utxoAt(ref);
  }

  /** The swap the validator would compute for `orderUtxo` against the current pool. */
  async quote(orderUtxo: UTxO): Promise<{ amountOut: bigint; pool: { utxo: UTxO; state: PoolState } }> {
    const o = decodeOrder(orderUtxo);
    const pools = await this.ctx.provider.fetchAddressUTxOs(this.scripts.poolAddress);
    const utxo = pools.find((u) => qty(u, this.scripts.authenPolicy + o.lp.name) > 0n && qty(u, this.scripts.authenPolicy + POOL_NFT) === 1n);
    if (!utxo) throw new Error("Pool for this order not found");
    const state = decodePool(utxo);
    const [rIn, rOut] = o.aToB ? [state.reserveA, state.reserveB] : [state.reserveB, state.reserveA];
    return { amountOut: amountOut(rIn, rOut, o.amountIn, state.feeNumerator), pool: { utxo, state } };
  }

  /**
   * Execute one SwapExactIn order against its pool, as the whitelisted batcher
   * (`wallet` must hold the batcher key and pays the fee). `datums` supplies
   * the full receiver datum for an `EODInlineDatum` receiver. Building fails
   * (script evaluation) when the slippage check fails for a non-killable order.
   */
  async batchOne(
    wallet: TxWallet,
    orderUtxo: UTxO,
    opts: { datums?: Data[]; batcherFee?: bigint; validForMs?: number } = {},
  ): Promise<{ built: BuiltTx; amountOut: bigint }> {
    const s = this.scripts;
    const o = decodeOrder(orderUtxo);
    const fee = opts.batcherFee ?? o.maxBatcherFee;
    const { amountOut: out, pool } = await this.quote(orderUtxo);
    const st = pool.state;
    const slippageOk = out >= o.minimumReceive;
    const receiver = serializeAddressObj((slippageOk ? o.receiver : o.refundReceiver) as never, this.ctx.networkId);
    const want = slippageOk ? o.receiverDatum : o.refundDatum;

    const [assetIn, assetOut] = o.aToB ? [st.assetA, st.assetB] : [st.assetB, st.assetA];
    const value = valueOf(orderUtxo);
    if (slippageOk) {
      value[unitOf(assetIn)] = (value[unitOf(assetIn)] ?? 0n) - o.amountIn;
      value[unitOf(assetOut)] = (value[unitOf(assetOut)] ?? 0n) + out;
    }
    // Killed orders are refunded less the fee; a non-killable one makes the batch fail.
    value.lovelace = value.lovelace! - fee;
    for (const k of Object.keys(value)) if (value[k] === 0n) delete value[k];

    const next: PoolState = slippageOk
      ? {
          ...st,
          reserveA: o.aToB ? st.reserveA + o.amountIn : st.reserveA - out,
          reserveB: o.aToB ? st.reserveB - out : st.reserveB + o.amountIn,
        }
      : st;
    const poolValue = valueOf(pool.utxo);
    poolValue[unitOf(st.assetA)] = poolValue[unitOf(st.assetA)]! + next.reserveA - st.reserveA;
    poolValue[unitOf(st.assetB)] = poolValue[unitOf(st.assetB)]! + next.reserveB - st.reserveB;

    const from = await chainTime(this.ctx.provider);
    const built = await this.builder.build(
      [
        referenceInput({ utxo: await this.globalSetting() }),
        spend.plutus({
          utxo: pool.utxo,
          script: { reference: await this.utxoAt(this.deployment.refs.pool) },
          redeemer: { data: mConStr0([]) }, // Batching
          datum: "inline",
        }),
        spend.plutus({
          utxo: orderUtxo,
          script: { reference: await this.utxoAt(this.deployment.refs.order) },
          redeemer: { data: mConStr0([]) }, // ApplyOrder
          datum: "inline",
        }),
        withdrawal.plutus({
          amount: 0n,
          script: { reference: await this.utxoAt(this.deployment.refs.batching) },
          // PoolBatchingRedeemer { batcher_index, orders_fee, input_indexes, pool_input_indexes_opt, vol_fees }
          redeemer: { data: mConStr0([0n, [fee], "00", mConStr1([]), [mConStr1([])]]) },
        }),
        // Order outputs come first: the validator reads them from the head of the list.
        output({ address: receiver, value, datum: receiverDatumOf(want, opts.datums), label: "receiver" }),
        output({ address: s.poolAddress, value: poolValue, datum: { type: "inline", data: poolDatumData(next, s.batchingHash) } }),
        guard.pubKey({ keyHash: this.deployment.batcherKeyHash }),
        validity({ from, until: from + (opts.validForMs ?? BATCH_WINDOW_MS) }),
      ],
      { payer: wallet },
    );
    return { built, amountOut: slippageOk ? out : 0n };
  }

  /**
   * Cancel an expired order, by anyone (`wallet` pays the fee): every asset
   * goes back to the refund receiver with its datum, less `tip` lovelace
   * (at most the order's max tip). Valid only once the chain is past the expiry.
   */
  async cancelExpired(wallet: TxWallet, orderUtxo: UTxO, opts: { datums?: Data[]; tip?: bigint } = {}): Promise<BuiltTx> {
    const o = decodeOrder(orderUtxo);
    if (!o.expiry) throw new Error("Order has no expiry");
    const tip = opts.tip ?? 0n;
    if (tip > o.expiry.maxTip) throw new Error("Tip above the order's max tip");
    const value = valueOf(orderUtxo);
    value.lovelace = value.lovelace! - tip;
    return this.builder.build(
      [
        spend.plutus({
          utxo: orderUtxo,
          script: { reference: await this.utxoAt(this.deployment.refs.order) },
          redeemer: { data: mConStr2([]) }, // CancelExpiredOrderByAnyone
          datum: "inline",
        }),
        withdrawal.plutus({
          amount: 0n,
          script: { reference: await this.utxoAt(this.deployment.refs.expiredCancel) },
          redeemer: { data: mConStr0([]) },
        }),
        output({
          address: serializeAddressObj(o.refundReceiver as never, this.ctx.networkId),
          value,
          datum: receiverDatumOf(o.refundDatum, opts.datums),
        }),
        validity({ from: Number(o.expiry.time) + 1 }),
      ],
      { payer: wallet },
    );
  }

  /**
   * How a vault spends an order it is canceller of (`OAMSpendScript`): the
   * order script by reference, `CancelOrderByOwner`; the vault's own spend
   * in the same transaction is the authorisation.
   */
  async ownerCancelSpend(orderUtxo: UTxO): Promise<LegSpend> {
    return {
      utxo: orderUtxo,
      script: { reference: await this.utxoAt(this.deployment.refs.order) },
      redeemer: mConStr1([]),
    };
  }

  /** Cancel by the order's canceller key (`wallet` must hold it); funds go to its change. */
  async cancelByOwner(wallet: TxWallet, orderUtxo: UTxO): Promise<BuiltTx> {
    const { changeAddress } = await this.builder.readPayer(wallet);
    return this.builder.build(
      [
        spend.plutus({
          utxo: orderUtxo,
          script: { reference: await this.utxoAt(this.deployment.refs.order) },
          redeemer: { data: mConStr1([]) }, // CancelOrderByOwner
          datum: "inline",
        }),
        guard.pubKey({ address: changeAddress }),
      ],
      { payer: wallet },
    );
  }
}

/** The output datum an `ExtraOrderDatum` asks for, from the datums given. */
function receiverDatumOf(want: { kind: number; hash?: string }, datums: Data[] = []) {
  if (want.kind === 0) return undefined;
  const data = datums.find((d) => datumHash(d) === want.hash);
  if (data === undefined) throw new Error(`Receiver datum ${want.hash} not supplied`);
  return want.kind === 2 ? ({ type: "inline", data } as const) : ({ type: "hash", data, embed: true } as const);
}
