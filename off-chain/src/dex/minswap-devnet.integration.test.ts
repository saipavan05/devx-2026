import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  mint,
  MeshWallet,
  type NativeScript,
  resolveNativeScriptHash,
  serializeData,
  serializeNativeScript,
  stringToHex,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { resolveNetwork, waitUntil } from "../node.js";
import { chainTime } from "../settings.js";
import { MinswapDevnet, submitAndWait } from "./minswap-devnet.js";

// Minswap V2 deployed privately on a local Yaci devnet, one key as admin and
// only batcher: deploy, create an ADA/token pool, execute a SwapExactIn order whose
// receiver is a script address with an inline datum and which carries a marker
// token, then refuse an order on slippage and cancel it, once expired, as a
// stranger. Runs only when a devnet is up (INDEXER_URL in ../.env).

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

(indexerUrl ? describe : describe.skip)("Minswap V2 on a Yaci devnet", () => {
  it("deploys, creates a pool, batches an order and cancels an expired one", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const newWallet = async (ada: string[]) => {
      const brewed = MeshWallet.brew();
      const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
      await w.init();
      const address = await w.getChangeAddress();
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
        if (i > 60) throw new Error("topup not seen");
        await wait(1000);
      }
      return { wallet: w, address, keyHash: deserializeAddress(address).pubKeyHash };
    };
    const admin = await newWallet(["10", "5000", "5000"]); // admin and batcher
    const user = await newWallet(["10", "500"]);
    const stranger = await newWallet(["10", "50"]);
    const ctx = { provider, network, networkId: 0 as const };
    const submit = (b: BuiltTx) => submitAndWait(provider, b);

    const started = Date.now();
    const dex = await MinswapDevnet.deploy(ctx, admin.wallet);
    console.log(`[minswap] deployed in ${Date.now() - started} ms`, dex.scripts.orderAddress);

    // Test token, minted by the admin under a single-signature policy.
    const tokenPolicy: NativeScript = { type: "sig", keyHash: admin.keyHash };
    const token = { policy: resolveNativeScriptHash(tokenPolicy), name: stringToHex("tMIN") };
    await submit(
      await new TxBuilder({ network, provider }).build(
        [mint.native({ script: tokenPolicy, assets: { [token.name]: 10_000_000n * ADA } })],
        { payer: admin.wallet },
      ),
    );

    // Pool: 1 000 ADA against 2 000 000 tMIN, 0.3 % fee.
    await submit(await dex.createPool(admin.wallet, { assetB: token, amountA: 1_000n * ADA, amountB: 2_000_000n * ADA, feeNumerator: 30n }));
    const pool0 = await dex.fetchPool(token);
    expect(pool0.state.reserveA).toBe(1_000n * ADA);

    // The user's marker token and the script receiver (native `all [sig user]`).
    const markerPolicy: NativeScript = { type: "sig", keyHash: user.keyHash };
    const markerUnit = resolveNativeScriptHash(markerPolicy) + stringToHex("MARKER");
    await submit(
      await new TxBuilder({ network, provider }).build(
        [mint.native({ script: markerPolicy, assets: { [stringToHex("MARKER")]: 2n } })],
        { payer: user.wallet },
      ),
    );
    const receiver = serializeNativeScript({ type: "all", scripts: [{ type: "sig", keyHash: user.keyHash }] }, undefined, 0).address;
    const receiverDatum = mConStr0([stringToHex("handoff")]);

    // --- Order 1: 10 ADA -> tMIN, executed by the test batcher -------------------------
    const now = await chainTime(provider);
    const placed = await dex.placeSwapOrder(user.wallet, {
      assetB: token,
      aToB: true,
      amountIn: 10n * ADA,
      minimumReceive: 1n,
      receiver,
      receiverDatum: { kind: "inline", data: receiverDatum },
      extraAssets: { [markerUnit]: 1n },
      expiry: { time: now + 3_600_000, maxTip: 300_000n },
    });
    await submit(placed.built);
    const orderUtxo = await dex.fetchOrder({ txHash: placed.built.txHash, outputIndex: placed.built.outputs.find((o) => o.label === "order")!.outputIndex });
    const quoted = (await dex.quote(orderUtxo)).amountOut;
    // (10 000 - 30) * 10 ADA * 2 000 000 / (10 000 * 1 000 + 9 970 * 10), in tMIN units
    expect(quoted).toBe((9_970n * 10n * ADA * 2_000_000n * ADA) / (10_000n * 1_000n * ADA + 9_970n * 10n * ADA));

    const batch = await dex.batchOne(admin.wallet, orderUtxo, { datums: [receiverDatum] });
    await submit(batch.built);
    const got = (await provider.fetchUTxOs(batch.built.txHash)).find((u) => u.output.address === receiver)!;
    const q = (unit: string) => BigInt(got.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
    expect(q(token.policy + token.name)).toBe(quoted);
    expect(q(markerUnit)).toBe(1n);
    expect(q("lovelace")).toBe(2n * ADA); // the deposit; swap amount and batcher fee are gone
    expect(deserializeDatum(got.output.plutusData!)).toEqual(deserializeDatum(serializeData(receiverDatum)));
    const pool1 = await dex.fetchPool(token);
    expect(pool1.state.reserveA).toBe(1_010n * ADA);
    expect(pool1.state.reserveB).toBe(2_000_000n * ADA - quoted);
    console.log(`[minswap] batched ${batch.built.txHash}: ${quoted} tMIN to the script receiver`);

    // --- Order 2: slippage too tight, refused; then cancelled once expired -------
    const expiry = (await chainTime(provider)) + 40_000;
    const tight = await dex.placeSwapOrder(user.wallet, {
      assetB: token,
      aToB: true,
      amountIn: 5n * ADA,
      minimumReceive: 1_000_000n * ADA,
      receiver,
      receiverDatum: { kind: "inline", data: receiverDatum },
      extraAssets: { [markerUnit]: 1n },
      expiry: { time: expiry, maxTip: 300_000n },
    });
    await submit(tight.built);
    const tightUtxo = await dex.fetchOrder({ txHash: tight.built.txHash, outputIndex: tight.built.outputs.find((o) => o.label === "order")!.outputIndex });
    let refusal = "";
    await expect(
      dex.batchOne(admin.wallet, tightUtxo, { datums: [receiverDatum] }).catch((e: unknown) => {
        refusal = e instanceof Error ? e.message : String(e);
        throw e;
      }),
    ).rejects.toThrow();
    console.log(`[minswap] slippage refusal: ${refusal.split("\n")[0]}`);

    await waitUntil(provider, expiry + 2_000);
    const cancel = await dex.cancelExpired(stranger.wallet, tightUtxo, { datums: [receiverDatum], tip: 300_000n });
    await submit(cancel);
    const back = (await provider.fetchUTxOs(cancel.txHash)).find((u) => u.output.address === receiver)!;
    const b = (unit: string) => BigInt(back.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
    expect(b("lovelace")).toBe(5n * ADA + 2n * ADA + 2n * ADA - 300_000n);
    expect(b(markerUnit)).toBe(1n);
    expect(deserializeDatum(back.output.plutusData!)).toEqual(deserializeDatum(serializeData(receiverDatum)));
    console.log(`[minswap] expired order cancelled by a stranger in ${cancel.txHash}; total ${Date.now() - started} ms`);
  }, 900_000);
});

