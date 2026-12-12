// The vault's life on a local Yaci devnet, one phase at a time, with the
// attacks of each phase tried between the honest steps. Two private Minswap V2
// deployments stand for two venues with a price gap; the operator's key is
// their only batcher. The red-team script runs every phase; the end-to-end
// test runs the same phases and checks the state after each.
import {
  type BuiltTx,
  deserializeAddress,
  MeshWallet,
  mint,
  type NativeScript,
  output,
  resolveNativeScriptHash,
  stringToHex,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import { MinswapDevnet } from "../dex/minswap-devnet.js";
import {
  type HandoffContext,
  HandoffVault,
  type MinswapLegSpec,
  mintTusd,
  placeBookOrder,
  type PoolRef,
  RETURN_DATUMS,
  TUSD_NAME,
  VaultSettingsInstance,
} from "../handoff.js";
import { resolveNetwork, waitForTx, waitUntil } from "../node.js";
import { chainTime } from "../settings.js";
import { type AssetClass, decodeMinswapPool, minswapRule, poolOut, type VaultSettings } from "../vault.js";
import { attacksAt, type Party, type Stage, type World } from "./attacks.js";

/** One refused attack, in the frontend's format (frontend/src/lib/logs.ts). */
export type RedTeamAttempt = { id: string; attack: string; guardrail: string; failingScript: string; reason: string; ts: string };
export type RedTeamReport = { generatedAt: string; attempts: RedTeamAttempt[] };

const ADA = 1_000_000n;
const BPS = 10_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** First useful line of a build error. */
function reasonOf(e: unknown): string {
  const text = e instanceof Error ? `${e.message} ${String((e as { cause?: unknown }).cause ?? "")}` : String(e);
  return text.split("\n").find((l) => l.trim() !== "")!.trim().slice(0, 300);
}

/** Thrown when an attack gets through, or fails for a reason other than a script. */
export class AttackNotRefused extends Error {}

type EvaluationFailure = { tag: string; index: number; label?: string };

/** The builder parts (handoff.ts labels) that run the vault script. */
const isVaultPart = (label?: string) => label === "state" || label === "vault-mint" || label === "vault-withdraw" || /^vault-return\d+$/.test(label ?? "");

/**
 * The vault redeemer that failed evaluation, or nothing when the build failed
 * elsewhere: another script, the balancer, a missing input.
 */
export function vaultFailure(e: unknown): string | undefined {
  const err = e as { code?: string; details?: { failures?: EvaluationFailure[] } };
  if (err?.code !== "EVALUATION_FAILED") return undefined;
  const f = err.details?.failures?.find((x) => isVaultPart(x.label));
  return f && `vault ${f.tag.toLowerCase()} #${f.index} (${f.label})`;
}

/** Try one attack; the vault script must be the one that fails. */
export async function tryAttack(a: import("./attacks.js").Attack, w: World): Promise<RedTeamAttempt> {
  try {
    await a.run(w);
  } catch (e) {
    const failed = vaultFailure(e);
    if (!failed) throw new AttackNotRefused(`${a.id}: refused, but not by the vault script: ${reasonOf(e)}`);
    return { id: a.id, attack: a.attack, guardrail: a.guardrail, failingScript: a.failingScript, reason: `${failed}: ${reasonOf(e)}`, ts: new Date().toISOString() };
  }
  throw new AttackNotRefused(`${a.id}: ACCEPTED, the guardrail did not hold`);
}

/** Collects attempts and prints one line per attack. */
export class Recorder {
  readonly attempts: RedTeamAttempt[] = [];
  /** Off: stages are skipped (a run that only needs the honest steps). */
  constructor(readonly on = true) {}
  async stage(stage: Stage, w: World): Promise<void> {
    if (!this.on) return;
    for (const a of attacksAt(stage)) {
      const r = await tryAttack(a, w);
      this.attempts.push(r);
      console.log(`[red team] ${r.id}: refused (${r.guardrail}): ${r.reason.slice(0, 120)}`);
    }
  }
  report(): RedTeamReport {
    return { generatedAt: new Date().toISOString(), attempts: this.attempts };
  }
}

type Actor = Party & { ctx: HandoffContext; words: string[] };

/** The pool of a devnet Minswap deployment, as the vault reads it. */
export async function minswapPoolRef(dex: MinswapDevnet, tusd: AssetClass): Promise<PoolRef> {
  const { utxo } = await dex.fetchPool(tusd);
  return { utxo, pool: decodeMinswapPool(utxo.output.plutusData!, tusd) };
}

/** Fund a fresh wallet from the devnet faucet, one UTxO per amount. */
export async function fundedWallet(provider: YaciProvider, ada: string[]): Promise<{ wallet: MeshWallet; words: string[]; address: string; keyHash: string }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const amount of ada) {
    // The faucet refuses overlapping top-ups, so retry each one.
    for (let i = 0; ; i++) {
      try {
        await provider.addressTopup(address, amount);
        break;
      } catch (e) {
        if (i >= 20) throw e;
        await wait(3000);
      }
    }
  }
  for (let i = 0; (await provider.fetchAddressUTxOs(address)).length < ada.length; i++) {
    if (i > 60) throw new Error("top-up not seen");
    await wait(1000);
  }
  return { wallet, words, address, keyHash: deserializeAddress(address).pubKeyHash };
}

export const DEVNET_SETTINGS = {
  maxLegLovelace: 60n * ADA,
  maxLegToken: 60n * ADA,
  maxBatcherFee: 2_500_000n,
  maxPriceDeviationBps: 300n,
  maxLegsPerWindow: 2n,
  maxWindowMs: 90_000n,
  withdrawWindowMs: 10_000n,
  periodMs: 86_400_000n,
  maxLossPerPeriod: 5n * ADA,
  depositCap: 10_000n * ADA,
  minDepositLovelace: 1_000n * ADA,
  mgmtFeeBps: 200n,
};

/** A vault with two Minswap venues on a devnet, and the steps of its life. */
export class DevnetRun {
  readonly rec: Recorder;
  op!: Actor; // tUSD minter, Settings owner, Minswap admin and batcher, depositor, fee recipient
  agent!: Actor;
  trader1!: Actor;
  trader2!: Actor;
  stranger!: Actor;
  /** Venue A sells tUSD cheap (0.70 per ADA), venue B buys it dear (0.30 per ADA). */
  dexA!: MinswapDevnet;
  dexB!: MinswapDevnet;
  tusd!: AssetClass;
  lpA!: AssetClass;
  lpB!: AssetClass;
  settings!: VaultSettingsInstance;
  live!: VaultSettings;
  vault!: HandoffVault;
  world!: World;
  network!: HandoffContext["network"];
  readonly provider: YaciProvider;

  constructor(
    private readonly indexerUrl: string,
    private readonly adminUrl: string,
    opts: { attacks?: boolean } = {},
  ) {
    this.provider = new YaciProvider(indexerUrl, adminUrl);
    this.rec = new Recorder(opts.attacks ?? true);
  }

  get tusdUnit() {
    return this.tusd.policy + this.tusd.name;
  }

  async submit(built: BuiltTx): Promise<string> {
    await built.sign();
    await built.submit();
    await waitForTx(this.provider, built.txHash);
    return built.txHash;
  }

  private async actor(ada: string[]): Promise<Actor> {
    const { wallet, address, keyHash, words } = await fundedWallet(this.provider, ada);
    return { wallet, address, keyHash, words, ctx: { provider: this.provider, network: this.network, wallet } };
  }

  /** Propose a settings change, wait out the proposal, apply it. */
  async govern(next: VaultSettings): Promise<void> {
    const p = await this.settings.propose(next, 20_000);
    await this.submit(p.built);
    await waitUntil(this.provider, p.applyAfter + 1_000);
    await this.submit(await this.settings.apply());
  }

  /** What venue `dex`'s pool pays now for `amount` in. */
  async quote(dex: MinswapDevnet, adaIn: boolean, amount: bigint): Promise<bigint> {
    return poolOut((await minswapPoolRef(dex, this.tusd)).pool, adaIn, amount);
  }

  leg(dex: MinswapDevnet, l: Pick<MinswapLegSpec, "adaIn" | "amount" | "minimumReceive"> & Partial<MinswapLegSpec>): MinswapLegSpec {
    return {
      venueAddress: dex.scripts.orderAddress,
      lpAsset: dex === this.dexA ? this.lpA : this.lpB,
      batcherFee: 2n * ADA,
      ...l,
    };
  }

  /**
   * Buy tUSD at A with `ada`, sell it at B. Each limit is the pool's quote
   * less 0.5 %, inside the vault's 3 % band; leg B's limit is moved by
   * `bBps` when given (above the market, so it never fills).
   */
  async pair(ada: bigint, opts: { bBps?: bigint; killableB?: boolean } = {}): Promise<[MinswapLegSpec, MinswapLegSpec]> {
    const got = ((await this.quote(this.dexA, true, ada)) * 9_950n) / BPS;
    const back = await this.quote(this.dexB, false, got);
    const minB = opts.bBps === undefined ? (back * 9_950n) / BPS : (back * (BPS + opts.bBps)) / BPS;
    return [
      this.leg(this.dexA, { adaIn: true, amount: ada, minimumReceive: got }),
      this.leg(this.dexB, { adaIn: false, amount: got, minimumReceive: minB, killable: opts.killableB }),
    ];
  }

  /** Buy at A and sell straight back at A, both limits the quote less 0.5 %. */
  async roundTrip(ada: bigint): Promise<MinswapLegSpec[]> {
    const got = ((await this.quote(this.dexA, true, ada)) * 9_950n) / BPS;
    const back = ((await this.quote(this.dexA, false, got)) * 9_950n) / BPS;
    return [
      this.leg(this.dexA, { adaIn: true, amount: ada, minimumReceive: got }),
      this.leg(this.dexA, { adaIn: false, amount: got, minimumReceive: back }),
    ];
  }

  /** Three in-band legs that pass every rule but the leg cap: leg B split in two. */
  async threeLegs(ada: bigint): Promise<MinswapLegSpec[]> {
    const [a, b] = await this.pair(ada);
    const half = b.amount / 2n;
    const rest = b.amount - half;
    const min = async (y: bigint) => ((await this.quote(this.dexB, false, y)) * 9_950n) / BPS;
    return [a, { ...b, amount: half, minimumReceive: await min(half) }, { ...b, amount: rest, minimumReceive: await min(rest) }];
  }

  async legsOf(txHash: string): Promise<{ a: UTxO; b: UTxO }> {
    const at = async (dex: MinswapDevnet) => (await this.vault.fetchLegs(dex.scripts.orderAddress)).find((u) => u.input.txHash === txHash)!;
    return { a: await at(this.dexA), b: await at(this.dexB) };
  }

  /** The batcher executes one order (a killable one that misses its limit is killed). */
  async batch(dex: MinswapDevnet, order: UTxO): Promise<void> {
    await this.submit((await dex.batchOne(this.op.wallet, order, { datums: RETURN_DATUMS, validForMs: 20_000 })).built);
  }

  /** An outside trader swaps at venue `dex`. Returns what they got. */
  async swap(dex: MinswapDevnet, who: Actor, aToB: boolean, amountIn: bigint): Promise<bigint> {
    const placed = await dex.placeSwapOrder(who.wallet, { assetB: this.tusd, aToB, amountIn, minimumReceive: 1n });
    await this.submit(placed.built);
    const order = await dex.fetchOrder({ txHash: placed.built.txHash, outputIndex: placed.built.outputs.find((o) => o.label === "order")!.outputIndex });
    const { amountOut } = await dex.quote(order);
    await this.submit((await dex.batchOne(this.op.wallet, order, { validForMs: 20_000 })).built);
    return amountOut;
  }

  async crossing(): Promise<{ x: UTxO; y: UTxO }> {
    const orders = await this.vault.fetchBookOrders();
    const x = orders.find((o) => o.output.amount.some((a) => a.unit === this.tusdUnit && BigInt(a.quantity) >= 10n * ADA))!;
    return { x, y: orders.find((o) => o !== x)! };
  }

  async waitTradeAfter(): Promise<void> {
    await waitUntil(this.provider, Number((await this.vault.fetchState()).state.tradeAfter) + 1_000);
  }

  // --- Phases ---------------------------------------------------------------------

  /** Settings, tUSD, two Minswap pools and the vault; the venues come in by governance; the first deposit. */
  async setup(): Promise<void> {
    this.network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: this.indexerUrl, adminUrl: this.adminUrl }, mnemonic: [] },
      this.provider,
    );
    this.op = await this.actor(["10", "10000", "10000"]);
    this.agent = await this.actor(["10", "1000"]);
    this.trader1 = await this.actor(["10", "1000"]);
    this.trader2 = await this.actor(["10", "1000"]);
    this.stranger = await this.actor(["10", "100"]);
    const { op, agent, provider, network } = this;

    const minted = await mintTusd(op.ctx, 1_000_000n * ADA);
    await this.submit(minted.built);
    this.tusd = { policy: minted.policyId, name: TUSD_NAME };
    await this.submit(
      await new TxBuilder({ network, provider }).build(
        [output({ address: this.trader1.address, value: { lovelace: 5n * ADA, [this.tusdUnit]: 100n * ADA } })],
        { payer: op.wallet },
      ),
    );
    await this.submit(
      await new TxBuilder({ network, provider }).build(
        [output({ address: this.trader2.address, value: { lovelace: 5n * ADA, [this.tusdUnit]: 200n * ADA } })],
        { payer: op.wallet },
      ),
    );
    // A token nobody listed, held by the agent.
    const junkPolicy: NativeScript = { type: "sig", keyHash: agent.keyHash };
    const junkUnit = resolveNativeScriptHash(junkPolicy) + stringToHex("JNK");
    await this.submit(
      await new TxBuilder({ network, provider }).build([mint.native({ script: junkPolicy, assets: { [stringToHex("JNK")]: 10n } })], { payer: agent.wallet }),
    );

    this.dexA = await MinswapDevnet.deploy({ provider, network, networkId: 0 }, op.wallet);
    await this.submit(await this.dexA.createPool(op.wallet, { assetB: this.tusd, amountA: 1_000n * ADA, amountB: 700n * ADA, feeNumerator: 30n }));
    this.dexB = await MinswapDevnet.deploy({ provider, network, networkId: 0 }, op.wallet);
    await this.submit(await this.dexB.createPool(op.wallet, { assetB: this.tusd, amountA: 1_000n * ADA, amountB: 300n * ADA, feeNumerator: 30n }));
    this.lpA = { policy: this.dexA.scripts.authenPolicy, name: this.dexA.lpName(this.tusd) };
    this.lpB = { policy: this.dexB.scripts.authenPolicy, name: this.dexB.lpName(this.tusd) };

    const base: VaultSettings = {
      ...DEVNET_SETTINGS,
      paused: false,
      agent: agent.keyHash,
      venues: [],
      allowedAssets: [{ policy: this.tusd.policy, names: [this.tusd.name] }],
      minProfitLovelace: ADA,
      minProfitToken: ADA,
      feeRecipient: op.address,
    };
    const launch = await VaultSettingsInstance.launch(op.ctx, base, 0);
    await this.submit(launch.built);
    this.settings = launch.instance;
    const init = await HandoffVault.init(op.ctx, this.settings, this.tusd.policy);
    await this.submit(init.built);
    this.vault = init.vault.usePools(async () => [await minswapPoolRef(this.dexA, this.tusd), await minswapPoolRef(this.dexB, this.tusd)]);
    await this.submit(await this.vault.registerStake());
    await this.vault.publishScripts((b) => this.submit(b));

    // A venue's rule needs the vault's hash, so the venues come in by a
    // governed change once the vault exists.
    const venue = (dex: MinswapDevnet, lp: AssetClass) => ({
      credential: { kind: "script" as const, hash: dex.scripts.orderHash },
      venue: { kind: "minswapV2" as const, rule: minswapRule(this.vault.scripts.vaultHash, this.vault.scripts.vaultAddress, lp), lpAsset: lp },
    });
    // Yaci Store hashes a datum with its map keys sorted, so a venue list out
    // of key order gets a data hash that does not match the datum. Sorted here.
    const venues = [venue(this.dexA, this.lpA), venue(this.dexB, this.lpB)].sort((x, y) => (x.credential.hash < y.credential.hash ? -1 : 1));
    this.live = { ...base, venues };
    console.log("[devnet] vault launched; approving the venues");
    await this.govern(this.live);
    console.log("[devnet] venues approved");

    this.world = {
      vault: this.vault,
      agent: this.agent,
      stranger: this.stranger,
      junkUnit,
      pair: (ada) => this.pair(ada),
      threeLegs: (ada) => this.threeLegs(ada),
      roundTrip: (ada) => this.roundTrip(ada),
      crossing: () => this.crossing(),
      chainTime: () => chainTime(provider),
    };
    await this.submit(await this.vault.deposit(1_000n * ADA, 500n * ADA));
    console.log("[devnet] first deposit in");
    await this.rec.stage("deposit", this.world);
    await this.submit((await this.vault.as(this.stranger.wallet).chargeFees()).built);
    console.log("[devnet] management fee charged");
  }

  /** Two crossing outside orders on the order book: X bids 0.5 tUSD per ADA, Y asks 0.4. */
  async placeCrossingOrders(): Promise<void> {
    const book = (owner: string, askNum: bigint, askDen: bigint, bidNum: bigint, bidDen: bigint) => ({
      owner: { kind: "key" as const, hash: owner },
      assetA: { policy: "", name: "" },
      assetB: this.tusd,
      askNum,
      askDen,
      bidNum,
      bidDen,
      prevInput: null,
    });
    const at = this.vault.scripts.orderBookAddress;
    // The vault sells 10 ADA to X for 5 tUSD and buys 12.5 ADA from Y with them, +2.5 ADA.
    await this.submit(await placeBookOrder(this.trader1.ctx, at, book(this.trader1.keyHash, 1n, 1n, 1n, 2n), { lovelace: 5n * ADA, [this.tusdUnit]: 20n * ADA }));
    await this.submit(await placeBookOrder(this.trader2.ctx, at, book(this.trader2.keyHash, 2n, 5n, 1n, 3n), { lovelace: 50n * ADA }));
  }

  /** Feature 1: the crossing orders taken in one transaction. */
  async feature1(): Promise<void> {
    await this.placeCrossingOrders();
    await this.rec.stage("arbitrage", this.world);
    const { x, y } = await this.crossing();
    await this.submit(
      await this.vault.as(this.agent.wallet).arbitrage(this.agent.keyHash, [
        { order: x, dA: 10n * ADA, dU: -5n * ADA },
        { order: y, dA: -12_500_000n, dU: 5n * ADA },
      ]),
    );
  }

  /** Window 1: 40 ADA through the gap; both legs fill and a stranger merges them. */
  async window1(): Promise<{ openTx: string; legs: [MinswapLegSpec, MinswapLegSpec] }> {
    await this.rec.stage("legs", this.world);
    const legs = await this.pair(40n * ADA);
    const opened = await this.vault.as(this.agent.wallet).open(this.agent.keyHash, legs);
    await this.submit(opened.built);
    await this.rec.stage("open", this.world);
    const { a, b } = await this.legsOf(opened.built.txHash);
    await this.batch(this.dexA, a);
    await this.batch(this.dexB, b);
    this.world.returns = await this.vault.fetchReturns();
    await this.rec.stage("returned", this.world);
    await this.submit(await this.vault.as(this.stranger.wallet).merge(this.world.returns));
    this.world.returns = undefined;
    return { openTx: opened.built.txHash, legs };
  }

  /** Window 2: leg A fills, leg B asks above the market and is cancelled by a stranger after the window. */
  async window2(): Promise<{ windowEnd: bigint; legB: UTxO }> {
    await this.waitTradeAfter();
    const legs = await this.pair(20n * ADA, { bBps: 250n });
    const opened = await this.vault.as(this.agent.wallet).open(this.agent.keyHash, legs, { windowMs: 30_000, validForMs: 20_000 });
    await this.submit(opened.built);
    const { a, b } = await this.legsOf(opened.built.txHash);
    await this.batch(this.dexA, a);
    await this.submit(await this.vault.as(this.stranger.wallet).merge());
    this.world.legSpend = await this.dexB.ownerCancelSpend(b);
    await this.rec.stage("pending", this.world);
    await waitUntil(this.provider, Number(opened.windowEnd) + 2_000);
    await this.submit(await this.vault.as(this.stranger.wallet).cancel([this.world.legSpend], "after-window"));
    this.world.legSpend = undefined;
    return { windowEnd: opened.windowEnd, legB: b };
  }

  async paused(): Promise<void> {
    await this.govern({ ...this.live, paused: true });
    await this.waitTradeAfter();
    await this.rec.stage("paused", this.world);
  }

  async unpause(): Promise<void> {
    await this.govern(this.live);
  }

  /**
   * Window 3: an outside trader pushes A's tUSD price up just before Open and
   * takes it back after. Leg B is killable and asks above the market, so the
   * batcher kills it and keeps its fee. Valued at the pushed Open price the
   * window loses less than at the close's; the close takes the lower result,
   * which spends the loss budget and halts trading.
   */
  async window3(): Promise<void> {
    await this.waitTradeAfter();
    const pushed = await this.swap(this.dexA, this.trader2, true, 150n * ADA);
    const legs = await this.pair(20n * ADA, { bBps: 250n, killableB: true });
    const opened = await this.vault.as(this.agent.wallet).open(this.agent.keyHash, legs);
    await this.submit(opened.built);
    const { a, b } = await this.legsOf(opened.built.txHash);
    await this.batch(this.dexA, a);
    await this.batch(this.dexB, b);
    await this.swap(this.dexA, this.trader2, false, pushed);
    this.world.returns = await this.vault.fetchReturns();
    await this.rec.stage("closing", this.world);
    await this.submit(await this.vault.as(this.stranger.wallet).merge(this.world.returns));
    this.world.returns = undefined;
  }

  async halted(): Promise<void> {
    await this.waitTradeAfter();
    await this.rec.stage("halted", this.world);
  }
}

/** Every phase in order; the red-team script's devnet run. */
export async function runDevnet(indexerUrl: string, adminUrl: string): Promise<RedTeamReport> {
  const run = new DevnetRun(indexerUrl, adminUrl);
  console.log("[red team] setting up the devnet vault");
  await run.setup();
  await run.feature1();
  await run.window1();
  await run.window2();
  await run.paused();
  await run.unpause();
  await run.window3();
  await run.halted();
  return run.rec.report();
}
