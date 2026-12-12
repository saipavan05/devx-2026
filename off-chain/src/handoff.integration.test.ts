import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  mConStr0,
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
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { amountOut, MinswapDevnet } from "./dex/minswap-devnet.js";
import {
  type HandoffContext,
  HandoffVault,
  type MinswapLegSpec,
  mintTusd,
  placeBookOrder,
  RETURN_DATUMS,
  TUSD_NAME,
  VaultSettingsInstance,
} from "./handoff.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { chainTime } from "./settings.js";
import { type AssetClass, minswapRule, type VaultSettings, windowResult } from "./vault.js";

// The vault's life on a local Yaci devnet, against a private Minswap V2
// deployment whose only batcher is the operator's key. Feature 1 takes two
// crossing outside orders on the order book in one transaction; feature 2
// places paired limit legs at Minswap, has them executed or cancelled, and
// closes the books. Between the honest steps a malicious agent (or a
// stranger) tries the moves the guardrails exist to stop, and each one must
// fail script evaluation while the transaction is built.
//
// Runs only when a devnet is up (INDEXER_URL) and the blueprint is bundled.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const WITHDRAW_WINDOW_MS = 10_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Actor = { wallet: MeshWallet; address: string; keyHash: string; ctx: HandoffContext };

/** Expect a build to fail in script evaluation, and log why. */
async function refused(label: string, rule: string, attempt: () => Promise<unknown>): Promise<void> {
  let message = "";
  await expect(
    attempt().catch((e: unknown) => {
      message = e instanceof Error ? `${e.message} ${String((e as { cause?: unknown }).cause ?? "")}` : String(e);
      throw e;
    }),
    label,
  ).rejects.toThrow();
  expect(message, `${label}: refused, but not by a script`).toMatch(/script|evaluat|validator|SCRIPT/i);
  console.log(`[red team] ${label}: refused (${rule}): ${message.split("\n")[0]!.slice(0, 160)}`);
}

(canRun ? describe : describe.skip)("Handoff Protocol on a Yaci devnet", () => {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  let network: HandoffContext["network"];
  let op: Actor; // operator: tUSD, Settings, Minswap admin and batcher, depositor, fee recipient
  let agent: Actor;
  let trader1: Actor;
  let trader2: Actor;
  let stranger: Actor;
  let dex: MinswapDevnet;
  let tusd: AssetClass;
  let lp: AssetClass;
  let settings: VaultSettingsInstance;
  let live: VaultSettings;
  let vault: HandoffVault;
  let junkUnit: string;

  const submit = async (built: BuiltTx) => {
    await built.sign();
    await built.submit();
    await waitForTx(provider, built.txHash);
    return built.txHash;
  };

  const actor = async (ada: string[]): Promise<Actor> => {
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
    return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash, ctx: { provider, network, wallet } };
  };

  /** Propose a settings change, wait out the proposal, apply it. */
  const govern = async (next: VaultSettings) => {
    const p = await settings.propose(next, 20_000);
    await submit(p.built);
    await waitUntil(provider, p.applyAfter + 1_000);
    await submit(await settings.apply());
  };

  const leg = (l: Omit<MinswapLegSpec, "venueAddress" | "lpAsset" | "batcherFee"> & Partial<MinswapLegSpec>): MinswapLegSpec => ({
    venueAddress: dex.scripts.orderAddress,
    lpAsset: lp,
    batcherFee: 2n * ADA,
    maxTip: 300_000n,
    ...l,
  });

  /** What the pool pays now for `amount` in. */
  const quote = async (adaIn: boolean, amount: bigint) => {
    const { state } = await dex.fetchPool(tusd);
    return adaIn ? amountOut(state.reserveA, state.reserveB, amount, state.feeNumerator) : amountOut(state.reserveB, state.reserveA, amount, state.feeNumerator);
  };

  /** Paired legs: `ada` in for tUSD at the market, and that tUSD back for `ada` plus fees and 1 ADA. */
  const pair = async (ada: bigint, opts: { killableB?: boolean } = {}) => {
    const got = await quote(true, ada);
    const a = leg({ adaIn: true, amount: ada, minimumReceive: got });
    const b = leg({ adaIn: false, amount: got, minimumReceive: ada + 5n * ADA, killable: opts.killableB });
    return [a, b];
  };

  const legsOf = async (txHash: string) => (await vault.fetchLegs(dex.scripts.orderAddress)).filter((u) => u.input.txHash === txHash);

  const batch = async (order: UTxO) => submit((await dex.batchOne(op.wallet, order, { datums: RETURN_DATUMS, validForMs: 20_000 })).built);

  beforeAll(async () => {
    network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    op = await actor(["10", "10000", "10000"]);
    agent = await actor(["10", "1000"]);
    trader1 = await actor(["10", "1000"]);
    trader2 = await actor(["10", "1000"]);
    stranger = await actor(["10", "100"]);
  }, 600_000);

  it("launches Settings, tUSD, a Minswap pool and the vault, and approves the venue by governance", async () => {
    const minted = await mintTusd(op.ctx, 1_000_000n * ADA);
    await submit(minted.built);
    tusd = { policy: minted.policyId, name: TUSD_NAME };
    const tusdUnit = tusd.policy + tusd.name;
    await submit(
      await new TxBuilder({ network, provider }).build(
        [output({ address: trader1.address, value: { lovelace: 5n * ADA, [tusdUnit]: 100n * ADA } })],
        { payer: op.wallet },
      ),
    );
    // A token nobody listed, held by the agent.
    const junkPolicy: NativeScript = { type: "sig", keyHash: agent.keyHash };
    junkUnit = resolveNativeScriptHash(junkPolicy) + stringToHex("JNK");
    await submit(
      await new TxBuilder({ network, provider }).build([mint.native({ script: junkPolicy, assets: { [stringToHex("JNK")]: 10n } })], {
        payer: agent.wallet,
      }),
    );

    dex = await MinswapDevnet.deploy({ provider, network, networkId: 0 }, op.wallet);
    // 1 000 ADA against 500 tUSD, 0.3 %.
    await submit(await dex.createPool(op.wallet, { assetB: tusd, amountA: 1_000n * ADA, amountB: 500n * ADA, feeNumerator: 30n }));
    lp = { policy: dex.scripts.authenPolicy, name: dex.lpName(tusd) };

    const base: VaultSettings = {
      paused: false,
      agent: agent.keyHash,
      venues: [],
      allowedAssets: [{ policy: tusd.policy, names: [tusd.name] }],
      minProfitLovelace: ADA,
      minProfitToken: ADA,
      maxLegLovelace: 60n * ADA,
      maxLegToken: 60n * ADA,
      maxBatcherFee: 2_500_000n,
      maxWindowMs: 90_000n,
      withdrawWindowMs: WITHDRAW_WINDOW_MS,
      periodMs: 86_400_000n,
      maxLossPerPeriod: ADA,
      depositCap: 10_000n * ADA,
      mgmtFeeBps: 200n,
      perfFeeBps: 2_000n,
      feeRecipient: op.address,
    };
    const launch = await VaultSettingsInstance.launch(op.ctx, base, 0);
    await submit(launch.built);
    settings = launch.instance;

    const init = await HandoffVault.init(op.ctx, settings, tusd.policy);
    await submit(init.built);
    vault = init.vault;
    await submit(await vault.registerStake());

    // The Minswap venue needs the vault's hash in its rule, so it comes in by
    // a governed change once the vault exists.
    live = {
      ...base,
      venues: [
        {
          credential: { kind: "script", hash: dex.scripts.orderHash },
          venue: { kind: "minswapV2", rule: minswapRule(vault.scripts.vaultHash, vault.scripts.vaultAddress, lp), lpAsset: lp },
        },
      ],
    };
    await govern(live);
    expect(Number((await settings.fetch()).raw.fields?.[1]?.constructor)).toBe(1); // no proposal pending

    await submit(await vault.deposit(300n * ADA, 150n * ADA));
    const s = await vault.fetchState();
    expect(s.state.shares).toBe(300n * ADA);
    expect(s.u).toBe(150n * ADA);

    // Anyone may charge fees; the first charge also sets the high-water mark.
    const fees = await vault.as(stranger.wallet).chargeFees();
    await submit(fees.built);
    const after = await vault.fetchState();
    expect(fees.shares).toBeGreaterThan(0n);
    expect(after.state.shares).toBe(300n * ADA + fees.shares);
    expect(after.state.hwm).toBeGreaterThan(0n);
  }, 900_000);

  // Order X bids 0.5 tUSD per ADA, order Y asks 0.4: the vault sells 10 ADA to
  // X for 5 tUSD and buys 12.5 ADA from Y with them, +2.5 ADA.
  const crossing = async () => {
    const orders = await vault.fetchBookOrders();
    const x = orders.find((o) => o.output.amount.some((a) => a.unit === tusd.policy + tusd.name && BigInt(a.quantity) >= 10n * ADA))!;
    const y = orders.find((o) => o !== x)!;
    return { x, y };
  };

  it("feature 1: takes two crossing outside orders at a profit in one transaction", async () => {
    const book = (owner: string, askNum: bigint, askDen: bigint, bidNum: bigint, bidDen: bigint) => ({
      owner: { kind: "key" as const, hash: owner },
      assetA: { policy: "", name: "" },
      assetB: tusd,
      askNum,
      askDen,
      bidNum,
      bidDen,
      prevInput: null,
    });
    const tusdUnit = tusd.policy + tusd.name;
    await submit(await placeBookOrder(trader1.ctx, vault.scripts.orderBookAddress, book(trader1.keyHash, 1n, 1n, 1n, 2n), { lovelace: 5n * ADA, [tusdUnit]: 20n * ADA }));
    await submit(await placeBookOrder(trader2.ctx, vault.scripts.orderBookAddress, book(trader2.keyHash, 2n, 5n, 1n, 3n), { lovelace: 50n * ADA }));
    const { x, y } = await crossing();
    const honest = [
      { order: x, dA: 10n * ADA, dU: -5n * ADA },
      { order: y, dA: -12_500_000n, dU: 5n * ADA },
    ];
    const asAgent = vault.as(agent.wallet);

    await refused("arbitrage that ends poorer", "tUSD after < tUSD before", () =>
      asAgent.arbitrage(agent.keyHash, [honest[0]!, { order: y, dA: -12_500_000n, dU: 6n * ADA }]),
    );
    await refused("pay itself: the agent keeps the profit", "no minimum profit left in the pool", () =>
      asAgent.arbitrage(agent.keyHash, honest, { skimTo: { address: agent.address, lovelace: 2_500_000n } }),
    );
    await refused("a stranger runs the arbitrage", "agent signature", () =>
      vault.as(stranger.wallet).arbitrage(stranger.keyHash, honest),
    );

    const before = await vault.fetchState();
    await submit(await asAgent.arbitrage(agent.keyHash, honest));
    const after = await vault.fetchState();
    expect(after.a - before.a).toBe(2_500_000n);
    expect(after.u).toBe(before.u);
    expect(after.state).toEqual(before.state);
    console.log(`[feature 1] arbitrage: pool +2.5 ADA, tUSD unchanged; agent paid the fee`);
  }, 600_000);

  it("feature 2: paired legs at Minswap fill, merge, and close the books with a profit", async () => {
    const asAgent = vault.as(agent.wallet);
    const [a, b] = await pair(40n * ADA);
    const okA = a!;
    const okB = b!;

    await refused("pay itself: a leg paid to the agent's address", "fewer than two legs; state value must fall only into legs", () =>
      asAgent.open(agent.keyHash, [okA, { ...okB, tamper: { address: agent.address } }]),
    );
    await refused("wrong receiver in a leg datum", "venue DataCheck and adapter: receiver = vault", () =>
      asAgent.open(agent.keyHash, [{ ...okA, tamper: { receiver: agent.address } }, okB]),
    );
    await refused("wrong canceller in a leg datum", "venue DataCheck and adapter: canceller = OAMSpendScript(vault)", () =>
      asAgent.open(agent.keyHash, [{ ...okA, tamper: { canceller: mConStr0([agent.keyHash]) } }, okB]),
    );
    await refused("unlisted asset in a leg", "legs hold only ADA, tUSD and ORD; allow-list", () =>
      asAgent.open(agent.keyHash, [{ ...okA, tamper: { extra: { [junkUnit]: 1n } } }, okB]),
    );
    const [bigA, bigB] = await pair(60n * ADA);
    await refused("exceed the exposure cap", "lovelace in legs > max_leg_lovelace", () => asAgent.open(agent.keyHash, [bigA!, bigB!]));
    await refused("overpay the batcher", "batcher fee > max_batcher_fee", () =>
      asAgent.open(agent.keyHash, [{ ...okA, batcherFee: 3n * ADA }, { ...okB, minimumReceive: okB.minimumReceive + ADA }]),
    );
    await refused("legs that lose if both fill", "paired-limit rule", () =>
      asAgent.open(agent.keyHash, [okA, { ...okB, minimumReceive: okA.amount + 3n * ADA }]),
    );
    const late = BigInt(await chainTime(provider)) + 3_600_000n;
    await refused("a leg that outlives the window", "expiry <= window_end", () =>
      asAgent.open(agent.keyHash, [{ ...okA, expiry: late }, okB]),
    );

    const before = await vault.fetchState();
    const opened = await asAgent.open(agent.keyHash, [okA, okB]);
    await submit(opened.built);
    let s = await vault.fetchState();
    const w = s.state.window!;
    expect(s.state.pending).toBe(2n);
    expect(s.state.window).toEqual({
      startLovelace: before.a,
      startToken: before.u,
      priceNum: okA.minimumReceive + okB.amount,
      priceDen: okA.amount + okB.minimumReceive,
      windowEnd: opened.windowEnd,
    });
    await refused("deposit while legs are out", "books closed (pending = 0)", () => vault.deposit(10n * ADA, 5n * ADA));
    await refused("withdraw while legs are out", "books closed (pending = 0)", () => vault.withdraw(10n * ADA));

    const [legA, legB] = await legsOf(opened.built.txHash).then((ls) => [
      ls.find((l) => l.output.amount.every((x) => x.unit !== tusd.policy + tusd.name))!,
      ls.find((l) => l.output.amount.some((x) => x.unit === tusd.policy + tusd.name))!,
    ]);
    await batch(legA!);
    // An outside trader buys tUSD at the pool, lifting its price past leg B's limit.
    const lift = await dex.placeSwapOrder(trader2.wallet, { assetB: tusd, aToB: true, amountIn: 150n * ADA, minimumReceive: 1n });
    await submit(lift.built);
    await batch((await dex.fetchOrder({ txHash: lift.built.txHash, outputIndex: lift.built.outputs.find((o) => o.label === "order")!.outputIndex })));
    await batch(legB!);

    const returns = await vault.fetchReturns();
    expect(returns).toHaveLength(2);
    await refused("merge that keeps value", "state output >= sum of returns", () =>
      vault.as(stranger.wallet).merge(returns, { keep: { address: stranger.address, lovelace: 2n * ADA } }),
    );
    await submit(await vault.as(stranger.wallet).merge(returns));
    s = await vault.fetchState();
    const result = windowResult(w, s.a, s.u);
    expect(s.state.pending).toBe(0n);
    expect(s.state.window).toBeNull();
    expect(s.state.periodLoss).toBe(0n);
    expect(result).toBeGreaterThanOrEqual(ADA);
    expect(s.state.tradeAfter).toBeGreaterThan(BigInt(await chainTime(provider)));
    console.log(`[feature 2] both legs filled; books closed, result +${result} lovelace at the reference price`);
  }, 600_000);

  it("feature 2: a leg left out past the window is cancelled by anyone, which reopens withdrawals", async () => {
    const asAgent = vault.as(agent.wallet);
    await waitUntil(provider, Number((await vault.fetchState()).state.tradeAfter) + 1_000);
    // Leg D asks far above the market and is never filled.
    const got = await quote(true, 20n * ADA);
    const c = leg({ adaIn: true, amount: 20n * ADA, minimumReceive: got });
    const d = leg({ adaIn: false, amount: got, minimumReceive: 25n * ADA });
    const opened = await asAgent.open(agent.keyHash, [c, d], { windowMs: 30_000, validForMs: 20_000 });
    await submit(opened.built);
    const legs = await legsOf(opened.built.txHash);
    const legC = legs.find((l) => l.output.amount.every((x) => x.unit !== tusd.policy + tusd.name))!;
    const legD = legs.find((l) => l !== legC)!;
    await batch(legC);
    await submit(await vault.as(stranger.wallet).merge());
    expect((await vault.fetchState()).state.pending).toBe(1n);

    const spendD = await dex.ownerCancelSpend(legD);
    await refused("block withdrawals: a stranger cancels before the window end", "agent signature or validity after window_end", () =>
      vault.as(stranger.wallet).cancel([spendD], "stranger-now"),
    );
    await refused("withdraw while a leg is pending", "books closed (pending = 0)", () => vault.withdraw(10n * ADA));

    await waitUntil(provider, Number(opened.windowEnd) + 2_000);
    const before = await vault.fetchState();
    await submit(await vault.as(stranger.wallet).cancel([spendD], "after-window"));
    const s = await vault.fetchState();
    expect(s.state.pending).toBe(0n);
    expect(s.state.window).toBeNull();
    expect(s.a - before.a).toBe(BigInt(legD.output.amount.find((x) => x.unit === "lovelace")!.quantity));
    console.log(`[feature 2] expired leg cancelled by a stranger; result ${windowResult(before.state.window!, s.a, s.u)} lovelace`);

    await submit(await vault.withdraw(10n * ADA));
    expect((await vault.fetchState()).state.shares).toBeLessThan(before.state.shares);
  }, 600_000);

  it("pause: the agent stops, depositors may still leave", async () => {
    await govern({ ...live, paused: true });
    const asAgent = vault.as(agent.wallet);
    await waitUntil(provider, Number((await vault.fetchState()).state.tradeAfter) + 1_000);
    const { x, y } = await crossing();
    await refused("arbitrage while paused", "Settings paused", () =>
      asAgent.arbitrage(agent.keyHash, [
        { order: x, dA: 10n * ADA, dU: -5n * ADA },
        { order: y, dA: -12_500_000n, dU: 5n * ADA },
      ]),
    );
    const [a, b] = await pair(20n * ADA);
    await refused("open legs while paused", "Settings paused", () => asAgent.open(agent.keyHash, [a!, b!]));
    await refused("deposit while paused", "Settings paused", () => vault.deposit(10n * ADA, 5n * ADA));
    await submit(await vault.withdraw(10n * ADA));
    await govern(live);
  }, 600_000);

  it("a window that loses more than the budget halts trading", async () => {
    const asAgent = vault.as(agent.wallet);
    await waitUntil(provider, Number((await vault.fetchState()).state.tradeAfter) + 1_000);
    // Leg F is killable and asks above the market: the batcher kills it and
    // keeps its fee, so the window ends about 1.5 ADA down.
    const [e, f] = await pair(20n * ADA, { killableB: true });
    const opened = await asAgent.open(agent.keyHash, [e!, f!]);
    await submit(opened.built);
    for (const l of await legsOf(opened.built.txHash)) await batch(l);
    const before = await vault.fetchState();
    await submit(await vault.as(stranger.wallet).merge());
    const s = await vault.fetchState();
    const result = windowResult(before.state.window!, s.a, s.u);
    expect(result).toBeLessThan(-ADA);
    expect(s.state.periodLoss).toBe(-result);
    expect(s.state.haltedUntil).toBe(s.state.periodEnd);
    console.log(`[feature 2] loss ${-result} lovelace > budget ${ADA}: halted until ${s.state.haltedUntil}`);

    await waitUntil(provider, Number(s.state.tradeAfter) + 1_000);
    const { x, y } = await crossing();
    await refused("arbitrage while halted", "validity start >= halted_until", () =>
      asAgent.arbitrage(agent.keyHash, [
        { order: x, dA: 10n * ADA, dU: -5n * ADA },
        { order: y, dA: -12_500_000n, dU: 5n * ADA },
      ]),
    );
    const [a, b] = await pair(20n * ADA);
    await refused("open legs while halted", "validity start >= halted_until", () => asAgent.open(agent.keyHash, [a!, b!]));

    // Withdrawals stay open: the operator leaves with every share.
    await submit(await vault.withdraw(s.state.shares));
    expect((await vault.fetchState()).state.shares).toBe(0n);
  }, 600_000);
});
