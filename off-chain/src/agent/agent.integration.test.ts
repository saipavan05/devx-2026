import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, deserializeAddress, deserializeDatum, MeshWallet, output, TxBuilder, type UTxO, type YaciProvider } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "../contract.js";
import { amountOut, MinswapDevnet } from "../dex/minswap-devnet.js";
import { HandoffVault, mintTusd, placeBookOrder, RETURN_DATUMS, TUSD_NAME, VaultSettingsInstance } from "../handoff.js";
import { waitForTx, waitUntil } from "../node.js";
import { minswapRule, type VaultSettings } from "../vault.js";
import { type Chain, chainFromEnv, ChainVaultSource } from "./config.js";
import { ChainExecutor, walletFromEnv } from "./executor.js";
import { tick, type Deps } from "./run.js";
import { DeterministicStrategy } from "./strategy.js";
import type { Decision, MarketSource, RawUtxo } from "./types.js";

// The agent against a Yaci devnet: one loop iteration takes two crossed
// order_book orders; then one window at the devnet Minswap pool, filled by the
// devnet batcher and merged by the next iteration. Runs only when INDEXER_URL is set.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const canRun = (process.env.INDEXER_URL ?? "").trim() !== "" && hasBundledBlueprint();
const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

(canRun ? describe : describe.skip)("Trading agent on a Yaci devnet", () => {
  let chain: Chain;
  let provider: YaciProvider;
  let op: MeshWallet;
  let opAddr: string;
  let vault: HandoffVault;
  let dex: MinswapDevnet;
  let tusd: { policy: string; name: string };
  let deps: Deps;
  let executor: ChainExecutor;
  let trader: MeshWallet;
  const logPath = join(mkdtempSync(join(tmpdir(), "agent-")), "decisions.jsonl");
  const logged = () =>
    readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { decision: Decision; txHash?: string; error?: string });

  const submit = async (b: BuiltTx) => {
    await b.sign();
    await b.submit();
    await waitForTx(provider, b.txHash);
  };

  const fund = async (address: string, ada: string[]) => {
    for (const amount of ada) {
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
  };

  const newWallet = async (ada: string[]) => {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    await fund(address, ada);
    return { wallet, words, address, keyHash: deserializeAddress(address).pubKeyHash };
  };

  /** Market with no pools; the order book is read from the vault's order_book address. */
  const market = (): MarketSource => ({
    utxosWithAsset: async () => [],
    utxosAtScript: async () =>
      (await vault.fetchBookOrders()).map(
        (u: UTxO): RawUtxo => ({
          ref: { txHash: u.input.txHash, index: u.input.outputIndex },
          address: u.output.address,
          lovelace: BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity),
          assets: u.output.amount
            .filter((a) => a.unit !== "lovelace")
            .map((a) => ({ policy: a.unit.slice(0, 56), name: a.unit.slice(56), quantity: BigInt(a.quantity) })),
          datum: deserializeDatum(u.output.plutusData!),
          spent: false,
        }),
      ),
  });

  beforeAll(async () => {
    chain = await chainFromEnv();
    provider = chain.provider as YaciProvider;
    const network = chain.network;
    const o = await newWallet(["10", "10000", "10000"]);
    op = o.wallet;
    opAddr = o.address;
    const agent = await newWallet(["10", "1000"]);
    const t1 = await newWallet(["10", "1000"]);
    const t2 = await newWallet(["10", "1000"]);

    const ctx = { provider, network, wallet: op };
    const minted = await mintTusd(ctx, 1_000_000n * ADA);
    await submit(minted.built);
    tusd = { policy: minted.policyId, name: TUSD_NAME };
    const unit = tusd.policy + tusd.name;
    await submit(
      await new TxBuilder({ network, provider }).build(
        [output({ address: t1.address, value: { lovelace: 5n * ADA, [unit]: 100n * ADA } })],
        { payer: op },
      ),
    );

    dex = await MinswapDevnet.deploy({ provider, network, networkId: 0 }, op);
    await submit(await dex.createPool(op, { assetB: tusd, amountA: 1_000n * ADA, amountB: 500n * ADA, feeNumerator: 30n }));
    const lp = { policy: dex.scripts.authenPolicy, name: dex.lpName(tusd) };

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
      withdrawWindowMs: 10_000n,
      periodMs: 86_400_000n,
      maxLossPerPeriod: ADA,
      depositCap: 10_000n * ADA,
      mgmtFeeBps: 200n,
      perfFeeBps: 2_000n,
      feeRecipient: opAddr,
    };
    const launch = await VaultSettingsInstance.launch(ctx, base, 0);
    await submit(launch.built);
    const init = await HandoffVault.init(ctx, launch.instance, tusd.policy);
    await submit(init.built);
    await submit(await init.vault.registerStake());
    const live: VaultSettings = {
      ...base,
      venues: [
        {
          credential: { kind: "script", hash: dex.scripts.orderHash },
          venue: { kind: "minswapV2", rule: minswapRule(init.vault.scripts.vaultHash, init.vault.scripts.vaultAddress, lp), lpAsset: lp },
        },
      ],
    };
    const p = await launch.instance.propose(live, 20_000);
    await submit(p.built);
    await waitUntil(provider, p.applyAfter + 1_000);
    await submit(await launch.instance.apply());
    await submit(await init.vault.deposit(300n * ADA, 150n * ADA));

    // Two outside orders: X bids 0.5 tUSD per ADA, Y asks 0.4.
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
    const at = init.vault.scripts.orderBookAddress;
    await submit(await placeBookOrder({ ...ctx, wallet: t1.wallet }, at, book(t1.keyHash, 1n, 1n, 1n, 2n), { lovelace: 5n * ADA, [unit]: 20n * ADA }));
    await submit(await placeBookOrder({ ...ctx, wallet: t2.wallet }, at, book(t2.keyHash, 2n, 5n, 1n, 3n), { lovelace: 50n * ADA }));

    // The agent wallet comes from a mnemonic in an env var, as run.ts reads it.
    process.env.AGENT_MNEMONIC_ENV = "AGENT_TEST_MNEMONIC";
    process.env.AGENT_TEST_MNEMONIC = agent.words.join(" ");
    const wallet = await walletFromEnv(chain);
    vault = init.vault.as(wallet);
    executor = new ChainExecutor(vault, provider, agent.keyHash, {
      minswap: { address: dex.scripts.orderAddress, lpAsset: lp, cancelSpend: (u) => dex.ownerCancelSpend(u) },
    });
    deps = { market: market(), vault: new ChainVaultSource(vault), strategy: new DeterministicStrategy(), executor, logPath, dryRun: false, tusd };
    trader = t2.wallet;
  }, 900_000);

  it("one iteration arbitrages the crossed orders and logs the tx hash", async () => {
    const before = await vault.fetchState();
    await tick(deps);
    const entry = logged().at(-1)!;
    expect(entry.error).toBeUndefined();
    expect(entry.decision.kind).toBe("arbitrage");
    expect(entry.txHash).toMatch(/^[0-9a-f]{64}$/);
    const after = await vault.fetchState();
    expect(after.a > before.a || after.u > before.u).toBe(true);
    expect(after.a).toBeGreaterThanOrEqual(before.a);
    expect(after.u).toBeGreaterThanOrEqual(before.u);
    expect(after.state).toEqual(before.state);
  }, 600_000);

  it("a window opens at the devnet Minswap pool, the batcher fills it, the next iteration merges", async () => {
    await waitUntil(provider, Number((await vault.fetchState()).state.tradeAfter) + 1_000);
    const { state } = await dex.fetchPool(tusd);
    const out = (adaIn: boolean, n: bigint) =>
      adaIn ? amountOut(state.reserveA, state.reserveB, n, state.feeNumerator) : amountOut(state.reserveB, state.reserveA, n, state.feeNumerator);
    const x = 40n * ADA;
    const got = out(true, x);
    const windowEnd = BigInt(Date.now() + 85_000);
    const open: Decision = {
      kind: "open",
      reason: "test window",
      windowEnd,
      guaranteedAda: 0n,
      guaranteedUsd: 0n,
      legs: [
        { venue: "minswap", direction: "adaToUsd", offer: x, minReceive: got, batcherFee: 2n * ADA, expiry: windowEnd },
        { venue: "minswap", direction: "usdToAda", offer: got, minReceive: x + 5n * ADA, batcherFee: 2n * ADA, expiry: windowEnd },
      ],
    };
    const hash = await executor.execute(open);
    const s = await vault.fetchState();
    expect(s.state.pending).toBe(2n);
    expect(s.state.window).not.toBeNull();

    const legs = (await vault.fetchLegs(dex.scripts.orderAddress)).filter((u) => u.input.txHash === hash);
    const tusdUnit = tusd.policy + tusd.name;
    const legA = legs.find((l) => l.output.amount.every((a) => a.unit !== tusdUnit))!;
    const legB = legs.find((l) => l !== legA)!;
    const batch = async (leg: UTxO) => submit((await dex.batchOne(op, leg, { datums: RETURN_DATUMS, validForMs: 20_000 })).built);
    await batch(legA);
    // An outside swap lifts the pool's price past leg B's limit.
    const lift = await dex.placeSwapOrder(trader, { assetB: tusd, aToB: true, amountIn: 150n * ADA, minimumReceive: 1n });
    await submit(lift.built);
    await submit((await dex.batchOne(op, await dex.fetchOrder({ txHash: lift.built.txHash, outputIndex: lift.built.outputs.find((o) => o.label === "order")!.outputIndex }), { validForMs: 20_000 })).built);
    await batch(legB);

    await tick(deps);
    const entry = logged().at(-1)!;
    expect(entry.error).toBeUndefined();
    expect(entry.decision.kind).toBe("merge");
    expect(entry.txHash).toMatch(/^[0-9a-f]{64}$/);
    const closed = await vault.fetchState();
    expect(closed.state.pending).toBe(0n);
    expect(closed.state.window).toBeNull();
  }, 600_000);
});
