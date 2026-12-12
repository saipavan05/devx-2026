import {
  type BuiltTx,
  certificate,
  type Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr0,
  mint,
  type NativeScript,
  type NetworkInput,
  networkConfig,
  output,
  type PartEntry,
  referenceInput,
  resolveNativeScriptHash,
  resolveScriptHash,
  serializeAddressObj,
  serializeNativeScript,
  serializeRewardAddress,
  spend,
  stringToHex,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
  withdrawal,
} from "@meshsdk/core";
import {
  applyParts,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

import { findSettingsUtxo, type GiftCardProvider, LANGUAGE_VERSION, type SettingsRef } from "./contract.js";
import { chainTime, PROPOSE_TTL_MS, type SettingsDeployment, settingsParams } from "./settings.js";
import {
  type AssetClass,
  bech32AddressData,
  closeBooks,
  decodeSettingsLimits,
  decodeVaultState,
  depositShares,
  feeShares,
  INITIAL_STATE,
  type LegTerms,
  minswapLegDatum,
  minswapLegTerms,
  openBook,
  type SundaeLeg,
  sundaeLegDatum,
  sundaeLegTerms,
  type Pool,
  poolPrice,
  ORD_NAME,
  orderAction,
  type OrderDatum,
  orderDatumData,
  RETURN_DATUM,
  SHARE_NAME,
  type SettingsLimits,
  THREAD_NAME,
  vaultAction,
  vaultMint,
  type VaultParams,
  type VaultScripts,
  vaultScripts,
  type VaultSettings,
  vaultSettingsData,
  type VaultState,
  vaultStateData,
  withdrawAmounts,
} from "./vault.js";

// Transaction builders for the vault, its Settings, the tUSD test
// token and the order book. Each returns an unsigned transaction, as
// ./contract.ts does. Mesh runs the scripts while building, so a transaction
// the validators would reject fails here, before anything is submitted.
//
// Several builders take a `tamper` argument so the tests can build the
// transactions a malicious agent would try. Honest callers leave it out.

const SLOT_MS = 1000;
/** How far back a validity range starts, so it is never ahead of the node. */
const LOOKBACK_MS = 60_000;

/** Round a time down to a slot boundary, so the on-chain bound is exactly it. */
export const toSlotTime = (ms: number) => Math.floor(ms / SLOT_MS) * SLOT_MS;

export type HandoffContext = {
  provider: GiftCardProvider;
  network: NetworkInput;
  wallet: TxWallet;
};

function networkIdOf(network: NetworkInput): 0 | 1 {
  return networkConfig(network).networkId === 1 ? 1 : 0;
}

function keyHashOf(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`${address} has no payment key`);
  return pubKeyHash;
}

type Value = Record<string, bigint>;

function valueOf(u: UTxO): Value {
  const v: Value = {};
  for (const a of u.output.amount) v[a.unit] = (v[a.unit] ?? 0n) + BigInt(a.quantity);
  return v;
}

function addValue(into: Value, v: Value, sign = 1n): Value {
  for (const [unit, q] of Object.entries(v)) into[unit] = (into[unit] ?? 0n) + sign * q;
  return into;
}

function dropZeros(v: Value): Value {
  for (const k of Object.keys(v)) if (v[k] === 0n) delete v[k];
  return v;
}

// --- Plutus JSON → Mesh Data, to carry an on-chain value forward unchanged ---

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  list?: PlutusJson[];
  map?: { k: PlutusJson; v: PlutusJson }[];
  int?: number | bigint;
  bytes?: string;
};

export function jsonToData(j: PlutusJson): Data {
  if (j.bytes !== undefined) return j.bytes;
  if (j.int !== undefined) return BigInt(j.int);
  if (j.list !== undefined) return j.list.map(jsonToData);
  if (j.map !== undefined) return new Map(j.map.map(({ k, v }) => [jsonToData(k), jsonToData(v)]));
  if (typeof j.constructor === "number" || typeof j.constructor === "bigint") {
    return { alternative: Number(j.constructor), fields: (j.fields ?? []).map(jsonToData) };
  }
  throw new Error("Unrecognised Plutus data");
}

// --- Settings (ContractsLibrary settings_typed, used as-is) -----------------

/** Settings holding a `VaultSettingsDatum`, driven by the library's parts. */
export class VaultSettingsInstance {
  readonly ref: SettingsRef;
  constructor(
    private readonly ctx: HandoffContext,
    readonly deployment: SettingsDeployment,
  ) {
    const script = settingsTypedScript(settingsParams(deployment));
    this.ref = {
      policyId: resolveScriptHash(script.code, script.version),
      tokenName: SETTINGS_TOKEN_NAME,
      address: settingsScriptAddress(script, networkIdOf(ctx.network)),
    };
  }

  private get script() {
    return settingsTypedScript(settingsParams(this.deployment));
  }

  private get builder() {
    return new TxBuilder({ network: this.ctx.network, provider: this.ctx.provider });
  }

  static async launch(
    ctx: HandoffContext,
    settings: VaultSettings,
    applyDelay: number,
  ): Promise<{ built: BuiltTx; instance: VaultSettingsInstance }> {
    const builder = new TxBuilder({ network: ctx.network, provider: ctx.provider });
    const { utxos, changeAddress } = await builder.readPayer(ctx.wallet);
    const seed = utxos[0];
    if (!seed) throw new Error("No UTxOs found in wallet");
    const authKeyHash = keyHashOf(changeAddress);
    const deployment: SettingsDeployment = {
      seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
      authKeyHash,
      applyDelay,
    };
    const instance = new VaultSettingsInstance(ctx, deployment);
    const parts = launchParts({
      script: instance.script,
      seedUtxo: toMeshUtxo(seed),
      datum: { current: vaultSettingsData(settings), next: null, nextApply: null },
      applyAuth: { kind: "key", hash: authKeyHash },
      networkId: networkIdOf(ctx.network),
      // Propose keeps the value, so it must cover the record and a pending
      // proposal of the same size, venue rules included.
      minUtxoLovelace: 12_000_000n,
    });
    return { built: await builder.build(parts, { payer: ctx.wallet }), instance };
  }

  async fetch(): Promise<{ utxo: UTxO; datum: SettingsDatum; raw: PlutusJson; limits: SettingsLimits }> {
    const utxo = await findSettingsUtxo(this.ctx.provider, this.ref);
    if (!utxo) throw new Error(`Settings UTxO not found at ${this.ref.address}`);
    const raw = deserializeDatum<PlutusJson>(utxo.output.plutusData!);
    const [current, next, nextApply] = raw.fields ?? [];
    const some = (o?: PlutusJson) => (Number(o?.constructor) === 0 ? o?.fields?.[0] : undefined);
    const nextValue = some(next);
    const applyAt = some(nextApply);
    return {
      utxo,
      raw,
      limits: decodeSettingsLimits(current!),
      datum: {
        current: jsonToData(current!),
        next: nextValue ? jsonToData(nextValue) : null,
        nextApply: applyAt?.int !== undefined ? Number(applyAt.int) : null,
      },
    };
  }

  /** Propose new settings; returns the earliest time they can be applied. */
  async propose(settings: VaultSettings, ttlMs = PROPOSE_TTL_MS): Promise<{ built: BuiltTx; applyAfter: number }> {
    const validFrom = await chainTime(this.ctx.provider);
    const { utxo, datum } = await this.fetch();
    const timing = { validFrom, applyDelay: this.deployment.applyDelay, ttlMs };
    const parts = proposeParts({
      ...timing,
      script: this.script,
      settingsUtxo: utxo,
      datum,
      newValue: vaultSettingsData(settings),
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.ctx.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  async apply(): Promise<BuiltTx> {
    const validFrom = await chainTime(this.ctx.provider);
    const { utxo, datum } = await this.fetch();
    const parts = applyParts({
      script: this.script,
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.ctx.wallet });
  }
}

// --- tUSD, the test token ------------------------------------------------------

export const TUSD_NAME = stringToHex("tUSD");

/** A single-signature policy: only the minter's key can mint tUSD. */
export function tusdPolicy(minterKeyHash: string): { script: NativeScript; policyId: string } {
  const script: NativeScript = { type: "sig", keyHash: minterKeyHash };
  return { script, policyId: resolveNativeScriptHash(script) };
}

export async function mintTusd(ctx: HandoffContext, amount: bigint): Promise<{ built: BuiltTx; policyId: string }> {
  const builder = new TxBuilder({ network: ctx.network, provider: ctx.provider });
  const { changeAddress } = await builder.readPayer(ctx.wallet);
  const { script, policyId } = tusdPolicy(keyHashOf(changeAddress));
  const built = await builder.build(
    [mint.native({ script, assets: { [TUSD_NAME]: amount } })],
    { payer: ctx.wallet },
  );
  return { built, policyId };
}

// --- The order book (feature 1 venue) ----------------------------------------

/** An outside trader posts a two-way order; `datum.owner` may close it. */
export async function placeBookOrder(
  ctx: HandoffContext,
  orderBookAddress: string,
  datum: OrderDatum,
  value: Value,
): Promise<BuiltTx> {
  const builder = new TxBuilder({ network: ctx.network, provider: ctx.provider });
  return builder.build(
    [output({ address: orderBookAddress, value, datum: { type: "inline", data: orderDatumData(datum) } })],
    { payer: ctx.wallet },
  );
}

/** One order taken in an arbitrage: its lovelace and tUSD change by `dA`, `dU`. */
export type BookFill = { order: UTxO; dA: bigint; dU: bigint };

// --- Feature 2 legs -------------------------------------------------------------

/**
 * A Minswap V2 leg: `amount` of the sold asset for at least `minimumReceive`
 * of the other. `expiry` defaults to the window end.
 */
export type MinswapLegSpec = {
  kind?: "minswap";
  venueAddress: string;
  lpAsset: AssetClass;
  adaIn: boolean;
  amount: bigint;
  minimumReceive: bigint;
  batcherFee: bigint;
  maxTip?: bigint;
  killable?: boolean;
  expiry?: bigint;
  /** Lovelace that comes back with the return (min-ADA of the receiver output). */
  deposit?: bigint;
  tamper?: {
    address?: string;
    receiver?: string;
    canceller?: Data;
    extra?: Value;
  };
};

/**
 * A SundaeSwap v4 leg: `amount` of the sold asset for at least
 * `minimumReceive` of the other; `budget` pays the scooper. No expiry.
 */
export type SundaeLegSpec = {
  kind: "sundae";
  venueAddress: string;
  adaIn: boolean;
  amount: bigint;
  minimumReceive: bigint;
  budget: bigint;
  config: string;
  swapModule: string;
  otherConstraints: [string, Data][];
  /** Lovelace that comes back with the return. */
  deposit?: bigint;
};

export type LegSpec = MinswapLegSpec | SundaeLegSpec;

/** A live leg spent under `Cancel`, through its venue's own cancel path. */
export type LegSpend = {
  utxo: UTxO;
  script: Parameters<typeof spend.plutus>[0]["script"];
  redeemer: Data;
  /** The leg's owner is Script(vault) (SundaeSwap): the cancel adds a zero withdrawal from the vault. */
  ownedByVault?: boolean;
};

/** Lovelace the state UTxO always keeps, so it stays above the ledger minimum. */
export const STATE_MIN_LOVELACE = 2_000_000n;

/** Who cancels: the agent (any time) or anyone, after the window end or (tests only) now. */
export type CancelAs = { agent: string } | "after-window" | "stranger-now";

/**
 * What a malicious merge or cancel may try: keep some value, value the window
 * at Open's price only, or reference and value only some pools (by index).
 */
export type SettleTamper = { keep?: { address: string; lovelace: bigint }; closeAtOpenPrice?: boolean; onlyPools?: number[] };

/** A venue's pool UTxO, read as a reference input, and what it holds. */
export type PoolRef = { utxo: UTxO; pool: Pool };

/**
 * Fetches the current pool UTxOs, one per venue in Settings. Open records the
 * first one's price, so the first must be the first leg's venue; a close
 * references all of them.
 */
export type PoolSource = () => Promise<PoolRef[]>;

/** Where the vault's and the order book's reference scripts live. */
export type ScriptRefs = { vault: { txHash: string; outputIndex: number }; orderBook: { txHash: string; outputIndex: number } };

/** Never-spendable native script (`any []`) that holds the reference scripts. */
const LOCKED: NativeScript = { type: "any", scripts: [] };

export class HandoffVault {
  readonly scripts: VaultScripts;
  /** Where Open and a close find the venues' pools. */
  pools?: PoolSource;
  /** Reference-script UTxOs; without them every transaction carries the scripts. */
  private refUtxos?: { vault: UTxO; orderBook: UTxO };

  constructor(
    private readonly ctx: HandoffContext,
    readonly params: VaultParams,
    readonly settings: VaultSettingsInstance,
  ) {
    this.scripts = vaultScripts(params, networkIdOf(ctx.network));
  }

  /** The same vault, built and paid for by another wallet. */
  as(wallet: TxWallet): HandoffVault {
    const v = new HandoffVault({ ...this.ctx, wallet }, this.params, this.settings);
    v.pools = this.pools;
    v.refUtxos = this.refUtxos;
    return v;
  }

  /**
   * Put the vault and order-book scripts on chain as reference scripts, at an
   * address nobody can spend from, one transaction each. The vault script
   * alone is most of a transaction's size limit, so the larger transactions
   * (arbitrage, Open, a close) need these.
   */
  async publishScripts(submit: (built: BuiltTx) => Promise<unknown>): Promise<ScriptRefs> {
    const locked = serializeNativeScript(LOCKED, undefined, networkIdOf(this.ctx.network)).address;
    const put = async (code: string) => {
      const built = await this.builder.build([output({ address: locked, value: {}, scriptRef: { code, version: LANGUAGE_VERSION } })], {
        payer: this.ctx.wallet,
      });
      await submit(built);
      return { txHash: built.txHash, outputIndex: 0 };
    };
    const refs = { vault: await put(this.scripts.vaultScript), orderBook: await put(this.scripts.orderBookScript) };
    await this.useScriptRefs(refs);
    return refs;
  }

  async useScriptRefs(refs: ScriptRefs): Promise<this> {
    const at = async (r: { txHash: string; outputIndex: number }) => {
      const u = (await this.ctx.provider.fetchUTxOs(r.txHash, r.outputIndex))[0];
      if (!u) throw new Error(`reference script ${r.txHash}#${r.outputIndex} not found`);
      return u;
    };
    this.refUtxos = { vault: await at(refs.vault), orderBook: await at(refs.orderBook) };
    return this;
  }

  /** The wallet that pays for and signs this vault's transactions. */
  get payer(): TxWallet {
    return this.ctx.wallet;
  }

  usePools(source: PoolSource): this {
    this.pools = source;
    return this;
  }

  private async fetchPools(): Promise<PoolRef[]> {
    const pools = this.pools ? await this.pools() : [];
    if (pools.length === 0) throw new Error("No pool to price against: call usePools first");
    return pools;
  }

  private get builder() {
    return new TxBuilder({ network: this.ctx.network, provider: this.ctx.provider });
  }

  private get script() {
    return this.refUtxos ? { reference: this.refUtxos.vault } : { code: this.scripts.vaultScript, version: LANGUAGE_VERSION };
  }

  private get orderScript() {
    return this.refUtxos ? { reference: this.refUtxos.orderBook } : { code: this.scripts.orderBookScript, version: LANGUAGE_VERSION };
  }

  get tokenUnit() {
    return this.params.tokenPolicy + this.params.tokenName;
  }

  /** Init: spends a wallet UTxO as the seed and mints the thread NFT. */
  static async init(
    ctx: HandoffContext,
    settings: VaultSettingsInstance,
    tokenPolicy: string,
  ): Promise<{ built: BuiltTx; vault: HandoffVault }> {
    const builder = new TxBuilder({ network: ctx.network, provider: ctx.provider });
    const { utxos } = await builder.readPayer(ctx.wallet);
    const seed = utxos.find((u) => Object.keys(u.value).length === 1) ?? utxos[0];
    if (!seed) throw new Error("No UTxOs found in wallet");
    const vault = new HandoffVault(
      ctx,
      {
        settingsPolicy: settings.ref.policyId,
        settingsName: settings.ref.tokenName,
        tokenPolicy,
        tokenName: TUSD_NAME,
        seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
      },
      settings,
    );
    const now = toSlotTime(await chainTime(ctx.provider));
    const from = now - LOOKBACK_MS;
    const built = await builder.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        // The fee clock must start inside this range.
        validity({ from, until: now + 120_000 }),
        mint.plutus({
          script: vault.script,
          redeemer: { data: vaultMint.init() },
          assets: { [THREAD_NAME]: 1n },
        }),
        output({
          address: vault.scripts.vaultAddress,
          value: { lovelace: STATE_MIN_LOVELACE, [vault.scripts.threadUnit]: 1n },
          datum: { type: "inline", data: vaultStateData({ ...INITIAL_STATE, lastFeeTime: BigInt(from) }) },
          label: "state",
        }),
      ],
      { payer: ctx.wallet },
    );
    return { built, vault };
  }

  /**
   * Register the vault's script credential (legacy certificate, no witness),
   * so the withdraw handler a SundaeSwap cancel calls can run.
   */
  async registerStake(): Promise<BuiltTx> {
    const stake = serializeRewardAddress(this.scripts.vaultHash, true, networkIdOf(this.ctx.network));
    return this.builder.build([certificate.legacyStakeRegistration({ stake })], { payer: this.ctx.wallet });
  }

  async fetchState(): Promise<{ utxo: UTxO; state: VaultState; a: bigint; u: bigint }> {
    // The whole address, not the asset-filtered query: Yaci Store updates that one later.
    const utxos = await this.ctx.provider.fetchAddressUTxOs(this.scripts.vaultAddress);
    const utxo = utxos.find((x) => x.output.amount.some((a) => a.unit === this.scripts.threadUnit));
    if (!utxo) throw new Error("Vault state UTxO not found");
    const v = valueOf(utxo);
    return { utxo, state: decodeVaultState(utxo.output.plutusData!), a: v.lovelace ?? 0n, u: v[this.tokenUnit] ?? 0n };
  }

  /** Vault UTxOs without the thread NFT: returns from legs, and strays. */
  async fetchReturns(): Promise<UTxO[]> {
    const utxos = await this.ctx.provider.fetchAddressUTxOs(this.scripts.vaultAddress);
    const allowed = new Set(["lovelace", this.tokenUnit, this.scripts.ordUnit]);
    return utxos.filter((x) => x.output.amount.every((a) => allowed.has(a.unit)));
  }

  /** Live legs at a venue address: its UTxOs carrying this vault's ORD. */
  async fetchLegs(venueAddress: string): Promise<UTxO[]> {
    const utxos = await this.ctx.provider.fetchAddressUTxOs(venueAddress);
    return utxos.filter((x) => x.output.amount.some((a) => a.unit === this.scripts.ordUnit));
  }

  /** Orders resting on the order book. */
  async fetchBookOrders(): Promise<UTxO[]> {
    return this.ctx.provider.fetchAddressUTxOs(this.scripts.orderBookAddress);
  }

  private stateValue(a: bigint, u: bigint): Value {
    const v: Value = { lovelace: a, [this.scripts.threadUnit]: 1n };
    if (u > 0n) v[this.tokenUnit] = u;
    return v;
  }

  private stateOutput(a: bigint, u: bigint, state: VaultState) {
    return output({
      address: this.scripts.vaultAddress,
      value: this.stateValue(a, u),
      datum: { type: "inline", data: vaultStateData(state) },
      label: "state",
    });
  }

  private spendState(utxo: UTxO, redeemer: Data) {
    return spend.plutus({ utxo, script: this.script, redeemer: { data: redeemer }, label: "state" });
  }

  private mintOwn(assets: Value) {
    return mint.plutus({ script: this.script, redeemer: { data: vaultMint.byState() }, assets, label: "vault-mint" });
  }

  /** A validity start at or after `notBefore`, unless that is still ahead of the chain. */
  private async window(notBefore = 0n, validForMs = 120_000) {
    const now = toSlotTime(await chainTime(this.ctx.provider));
    const after = Number(notBefore);
    const from = after <= now ? Math.max(now - LOOKBACK_MS, toSlotTime(after + SLOT_MS - 1)) : now - LOOKBACK_MS;
    return { now, from, until: now + validForMs };
  }

  async deposit(da: bigint, du: bigint, extraShares = 0n): Promise<BuiltTx> {
    const { utxo, state, a, u } = await this.fetchState();
    const { utxo: settingsUtxo } = await this.settings.fetch();
    const minted = depositShares(state.shares, { a, u }, da, du) + extraShares;
    return this.builder.build(
      [
        this.spendState(utxo, vaultAction.deposit()),
        this.mintOwn({ [SHARE_NAME]: minted }),
        this.stateOutput(a + da, u + du, { ...state, shares: state.shares + minted }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
      ],
      { payer: this.ctx.wallet },
    );
  }

  async withdraw(burn: bigint): Promise<BuiltTx> {
    const { utxo, state, a, u } = await this.fetchState();
    const share = withdrawAmounts(state.shares, { a, u }, burn);
    // Taking less than the pro-rata part is allowed; the state keeps its minimum.
    const out = { a: a - share.a < STATE_MIN_LOVELACE ? a - STATE_MIN_LOVELACE : share.a, u: share.u };
    return this.builder.build(
      [
        this.spendState(utxo, vaultAction.withdraw()),
        this.mintOwn({ [SHARE_NAME]: -burn }),
        this.stateOutput(a - out.a, u - out.u, { ...state, shares: state.shares - burn }),
      ],
      { payer: this.ctx.wallet },
    );
  }

  /**
   * Feature 1, agent only: take outside order-book orders in one transaction
   * with the state. The pool moves by the opposite of the orders' changes; the
   * agent's wallet pays the fee.
   */
  async arbitrage(
    agentKeyHash: string,
    fills: BookFill[],
    tamper: { skimTo?: { address: string; lovelace: bigint } } = {},
  ): Promise<BuiltTx> {
    const { utxo, state, a, u } = await this.fetchState();
    const { utxo: settingsUtxo } = await this.settings.fetch();
    const { from, until } = await this.window(state.haltedUntil);
    const skim = tamper.skimTo?.lovelace ?? 0n;
    let a2 = a - skim;
    let u2 = u;
    const orderParts: PartEntry[] = [];
    for (const f of fills) {
      a2 -= f.dA;
      u2 -= f.dU;
      const fields = (deserializeDatum<PlutusJson>(f.order.output.plutusData!).fields ?? []).slice(0, 7).map(jsonToData);
      const prev: Data = { alternative: 0, fields: [{ alternative: 0, fields: [f.order.input.txHash, BigInt(f.order.input.outputIndex)] }] };
      const value = valueOf(f.order);
      value.lovelace = (value.lovelace ?? 0n) + f.dA;
      value[this.tokenUnit] = (value[this.tokenUnit] ?? 0n) + f.dU;
      orderParts.push(
        spend.plutus({ utxo: f.order, script: this.orderScript, redeemer: { data: orderAction.fill() } }),
        output({
          address: this.scripts.orderBookAddress,
          value: dropZeros(value),
          datum: { type: "inline", data: { alternative: 0, fields: [...fields, prev] } },
        }),
      );
    }
    const parts: PartEntry[] = [
      this.spendState(utxo, vaultAction.arbitrage()),
      this.stateOutput(a2, u2, state),
      ...orderParts,
      guard.pubKey({ keyHash: agentKeyHash }),
      validity({ from, until }),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
    ];
    if (tamper.skimTo) parts.push(output({ address: tamper.skimTo.address, value: { lovelace: skim } }));
    return this.builder.build(parts, { payer: this.ctx.wallet });
  }

  /** A leg's output (address, value, datum) and the terms the vault's adapter reads. */
  legOutput(spec: LegSpec, windowEnd: bigint): { address: string; value: Value; datum: Data; terms: LegTerms } {
    return spec.kind === "sundae" ? this.sundaeLegOutput(spec) : this.minswapLegOutput(spec, windowEnd);
  }

  sundaeLegOutput(spec: SundaeLegSpec): { address: string; value: Value; datum: Data; terms: LegTerms } {
    const ada = { policy: "", name: "" };
    const token = { policy: this.params.tokenPolicy, name: this.params.tokenName };
    const leg: SundaeLeg = {
      offer: spec.adaIn ? ada : token,
      amount: spec.amount,
      receive: spec.adaIn ? token : ada,
      minimumReceive: spec.minimumReceive,
      budget: spec.budget,
      config: spec.config,
      swapModule: spec.swapModule,
      otherConstraints: spec.otherConstraints,
    };
    const terms = sundaeLegTerms(leg);
    const value: Value = { lovelace: terms.fee + (spec.deposit ?? 2_000_000n) + terms.offerLovelace, [this.scripts.ordUnit]: 1n };
    if (terms.offerToken > 0n) value[this.tokenUnit] = terms.offerToken;
    return { address: spec.venueAddress, value, datum: sundaeLegDatum(leg, this.scripts.vaultHash, this.scripts.vaultAddress), terms };
  }

  minswapLegOutput(spec: MinswapLegSpec, windowEnd: bigint): { address: string; value: Value; datum: Data; terms: LegTerms } {
    const leg = {
      lpAsset: spec.lpAsset,
      adaIn: spec.adaIn,
      amount: spec.amount,
      minimumReceive: spec.minimumReceive,
      batcherFee: spec.batcherFee,
      expiry: spec.expiry ?? windowEnd,
      maxTip: spec.maxTip ?? 0n,
      killable: spec.killable ?? false,
    };
    const t = spec.tamper ?? {};
    const terms = minswapLegTerms(leg);
    const value: Value = { lovelace: terms.fee + (spec.deposit ?? 2_000_000n), [this.scripts.ordUnit]: 1n };
    if (spec.adaIn) value.lovelace! += spec.amount;
    else value[this.tokenUnit] = spec.amount;
    addValue(value, t.extra ?? {});
    const receiver = t.receiver ? bech32AddressData(t.receiver) : undefined;
    const datum = minswapLegDatum(leg, this.scripts.vaultHash, this.scripts.vaultAddress, { canceller: t.canceller, receiver });
    return { address: t.address ?? spec.venueAddress, value, datum, terms };
  }

  /**
   * Feature 2, agent only: place a window of legs. Every leg carries one ORD;
   * the state records the window's opening balances, the first leg's pool
   * price and the window end. `windowMs` counts from the validity start.
   */
  async open(
    agentKeyHash: string,
    legs: LegSpec[],
    opts: { windowMs?: number; validForMs?: number; windowEnd?: bigint } = {},
  ): Promise<{ built: BuiltTx; windowEnd: bigint }> {
    const { utxo, state, a, u } = await this.fetchState();
    const { utxo: settingsUtxo, limits } = await this.settings.fetch();
    const pools = await this.fetchPools();
    const notBefore = state.tradeAfter > state.haltedUntil ? state.tradeAfter : state.haltedUntil;
    const { from, until } = await this.window(notBefore, opts.validForMs ?? 60_000);
    const windowEnd = opts.windowEnd ?? BigInt(from) + BigInt(opts.windowMs ?? Number(limits.maxWindowMs));
    const outs = legs.map((l) => this.legOutput(l, windowEnd));
    const book = openBook(outs.map((o) => ({ terms: o.terms, lovelace: o.value.lovelace ?? 0n, token: o.value[this.tokenUnit] ?? 0n })));
    const price = poolPrice(pools[0]!.pool);
    const next: VaultState = {
      ...state,
      pending: BigInt(outs.length),
      window: { startLovelace: a, startToken: u, priceNum: price.num, priceDen: price.den, windowEnd },
    };
    const parts: PartEntry[] = [
      this.spendState(utxo, vaultAction.open()),
      this.mintOwn({ [ORD_NAME]: BigInt(outs.length) }),
      this.stateOutput(a - book.heldLovelace, u - book.heldToken, next),
      ...outs.map((o, i) => output({ address: o.address, value: o.value, datum: { type: "inline", data: o.datum }, label: `leg${i}` })),
      guard.pubKey({ keyHash: agentKeyHash }),
      validity({ from, until }),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
      ...pools.map((p, i) => referenceInput({ utxo: p.utxo, label: `pool${i}` })),
    ];
    return { built: await this.builder.build(parts, { payer: this.ctx.wallet }), windowEnd };
  }

  /**
   * Sweep returns (and any live legs, under `Cancel`) into the state, burn
   * their ORD, and close the books when the last one comes in.
   */
  private async settle(
    action: "merge" | "cancel",
    returns: UTxO[],
    legs: LegSpend[],
    as: CancelAs | null,
    tamper: SettleTamper = {},
  ): Promise<BuiltTx> {
    const { utxo, state, a, u } = await this.fetchState();
    const { utxo: settingsUtxo, limits } = await this.settings.fetch();
    const now = toSlotTime(await chainTime(this.ctx.provider));
    const afterWindow = as === "after-window" && state.window ? toSlotTime(Number(state.window.windowEnd)) + SLOT_MS : 0;
    const from = Math.max(now - LOOKBACK_MS, afterWindow);
    const until = Math.max(from, now) + 120_000;
    const total: Value = {};
    for (const r of returns) addValue(total, valueOf(r));
    for (const l of legs) addValue(total, valueOf(l.utxo));
    const k = total[this.scripts.ordUnit] ?? 0n;
    const keep = tamper.keep?.lovelace ?? 0n;
    const a2 = a + (total.lovelace ?? 0n) - keep;
    const u2 = u + (total[this.tokenUnit] ?? 0n);
    const pending = state.pending - k;
    const closes = state.pending > 0n && pending === 0n;
    const allPools = closes ? await this.fetchPools() : [];
    const pools = tamper.onlyPools ? allPools.filter((_, i) => tamper.onlyPools!.includes(i)) : allPools;
    const prices = tamper.closeAtOpenPrice ? [] : pools.map((p) => poolPrice(p.pool));
    const next = closes ? closeBooks(state, limits, a2, u2, BigInt(until), prices) : { ...state, pending };
    const redeemer = action === "merge" ? vaultAction.merge() : vaultAction.cancel();
    const parts: PartEntry[] = [
      this.spendState(utxo, redeemer),
      ...returns.map((r, i) => spend.plutus({ utxo: r, script: this.script, redeemer: { data: redeemer }, label: `vault-return${i}` })),
      ...legs.map((l) => spend.plutus({ utxo: l.utxo, script: l.script, redeemer: { data: l.redeemer }, datum: "inline" })),
      this.stateOutput(a2, u2, next),
      validity({ from, until }),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
    ];
    parts.push(...pools.map((p, i) => referenceInput({ utxo: p.utxo, label: `pool${i}` })));
    if (k > 0n) parts.push(this.mintOwn({ [ORD_NAME]: -k }));
    if (legs.some((l) => l.ownedByVault)) {
      parts.push(withdrawal.plutus({ script: this.script, redeemer: { data: mConStr0([]) }, amount: 0n, label: "vault-withdraw" }));
    }
    if (as && typeof as === "object") parts.push(guard.pubKey({ keyHash: as.agent }));
    if (tamper.keep) parts.push(output({ address: tamper.keep.address, value: { lovelace: keep } }));
    return this.builder.build(parts, { payer: this.ctx.wallet });
  }

  /** Anyone: bring returns into the state. `returns` defaults to every one at the vault. */
  async merge(returns?: UTxO[], tamper: SettleTamper = {}): Promise<BuiltTx> {
    return this.settle("merge", returns ?? (await this.fetchReturns()), [], null, tamper);
  }

  /** Cancel live legs: the agent any time, anyone after the window end. */
  async cancel(legs: LegSpend[], as: CancelAs, returns: UTxO[] = [], tamper: SettleTamper = {}): Promise<BuiltTx> {
    return this.settle("cancel", returns, legs, as, tamper);
  }

  /** Anyone, books closed: the management fee as new shares. Refused while it rounds to 0. */
  async chargeFees(): Promise<{ built: BuiltTx; shares: bigint }> {
    const { utxo, state, a, u } = await this.fetchState();
    const { utxo: settingsUtxo, limits } = await this.settings.fetch();
    const { from, until } = await this.window(state.lastFeeTime);
    const t = BigInt(from);
    const f = feeShares(state.shares, t - state.lastFeeTime, limits.mgmtFeeBps);
    const recipient = serializeAddressObj(limits.feeRecipient as never, networkIdOf(this.ctx.network));
    const parts: PartEntry[] = [
      this.spendState(utxo, vaultAction.chargeFees()),
      this.stateOutput(a, u, { ...state, shares: state.shares + f, lastFeeTime: t }),
      validity({ from, until }),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
      this.mintOwn({ [SHARE_NAME]: f }),
      output({ address: recipient, value: { lovelace: 2_000_000n, [this.scripts.shareUnit]: f } }),
    ];
    return { built: await this.builder.build(parts, { payer: this.ctx.wallet }), shares: f };
  }
}

/** The inline datum a return carries, for a batcher that must reproduce it. */
export const RETURN_DATUMS: Data[] = [RETURN_DATUM];

