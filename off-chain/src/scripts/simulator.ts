// Outside traders for the demo: posts order_book orders that cross, so the
// vault's arbitrage has something to take, and swaps against the Minswap pool
// so its price moves.
//
//   npx tsx src/scripts/simulator.ts [--once] [--interval <seconds>] [--book-only]
//
// --book-only posts the crossing orders and places no pool swap.
// --sell-ada <n> (preprod) places one Minswap order selling n ADA into our pool and
// exits, which lowers the pool's tUSD-per-ADA price so a gap opens against SundaeSwap.
//
// Wallet: SIM_MNEMONIC_ENV names the variable that holds the mnemonic, and
// SIM_ENV_FILE is the env file that holds it. The mnemonic is never printed.
// The vault comes from AGENT_VAULT_PARAMS (its order book address and tUSD).
//
// Devnet (INDEXER_URL set): SIM_MINSWAP_DEPLOYMENT names a JSON file with the
// MinswapDeployment of the devnet pool. The wallet must hold tUSD and be the
// pool's batcher (the operator), which executes its own swap at once.
// Preprod (otherwise; Koios, or PROVIDER/PROVIDER_KEY): swap orders go to our
// ADA/tUSD Minswap V2 pool and wait for its batcher.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { config as loadDotenv, parse } from "dotenv";
import { deserializeAddress, MeshWallet, output, scriptAddress, serializeAddressObj, TxBuilder } from "@meshsdk/core";

import { type Chain, chainFromEnv, readIdentity, venuesFromDeployment } from "../agent/config.js";
import { MinswapDevnet, type MinswapDeployment } from "../dex/minswap-devnet.js";
import { type HandoffContext, jsonToData, placeBookOrder, RETURN_DATUMS } from "../handoff.js";
import { waitForTx } from "../node.js";
import { type AssetClass, type OrderDatum, poolOut, vaultScripts } from "../vault.js";

const ADA = 1_000_000n;
const PREPROD_TUSD: AssetClass = { policy: "2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b0", name: "74555344" };
// Minswap V2 preprod: order script, LP asset and pool script of our ADA/tUSD pool.
const MS_ORDER_HASH = "da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a";
const MS_POOL_HASH = "d6ba9b7509eac866288ff5072d2a18205ac56f744bc82dcd808cb8fe";
const MS_LP: AssetClass = { policy: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b", name: "6ec7c72e118a0b8bfad06408e1da769f0907beffeccd7f905426ee76fc504d5d" };

const say = (m: string) => console.log(`[simulator ${new Date().toISOString()}] ${m}`);

/** The wallet named by SIM_MNEMONIC_ENV, read from SIM_ENV_FILE when that is set. */
async function loadWallet(chain: Chain): Promise<MeshWallet> {
  const file = process.env.SIM_ENV_FILE;
  const file_vars = file ? parse(readFileSync(file)) : {};
  const name = process.env.SIM_MNEMONIC_ENV;
  if (!name) throw new Error("SIM_MNEMONIC_ENV must name the variable that holds the mnemonic");
  const phrase = file_vars[name] ?? process.env[name];
  if (!phrase) throw new Error(`${name} is not set (SIM_ENV_FILE=${file ?? "unset"})`);
  const words = phrase.trim().replace(/^"|"$/g, "").split(/[\s,]+/);
  const wallet = new MeshWallet({ networkId: 0, fetcher: chain.provider, submitter: chain.provider, key: { type: "mnemonic", words } });
  await wallet.init();
  return wallet;
}

async function send(chain: Chain, wallet: MeshWallet, built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(chain.provider as never, built.txHash);
  return built.txHash;
}

/** Two orders that cross: X bids 0.5 tUSD per ADA, Y asks 0.4, so ADA can be bought below and sold above. */
async function postCrossedOrders(ctx: HandoffContext, bookAddress: string, tusd: AssetClass, owner: string): Promise<string[]> {
  const unit = tusd.policy + tusd.name;
  const mk = (askNum: bigint, askDen: bigint, bidNum: bigint, bidDen: bigint): OrderDatum => ({
    owner: { kind: "key", hash: owner },
    assetA: { policy: "", name: "" },
    assetB: tusd,
    askNum, askDen, bidNum, bidDen,
    prevInput: null,
  });
  // One at a time: built together, both would select the same wallet inputs.
  const hashes: string[] = [];
  for (const [datum, value] of [
    [mk(1n, 1n, 1n, 2n), { lovelace: 5n * ADA, [unit]: 20n * ADA }],
    [mk(2n, 5n, 1n, 3n), { lovelace: 50n * ADA }],
  ] as const) {
    const b = await placeBookOrder(ctx, bookAddress, datum, value);
    await b.sign();
    await b.submit();
    await waitForTx(ctx.provider as never, b.txHash);
    hashes.push(b.txHash);
    await new Promise((r) => setTimeout(r, 12_000)); // the wallet caches its UTxOs for 10 s
  }
  return hashes;
}

// --- Devnet swaps ---------------------------------------------------------------

async function devnetSwap(chain: Chain, wallet: MeshWallet, tusd: AssetClass, round: number): Promise<void> {
  const file = process.env.SIM_MINSWAP_DEPLOYMENT;
  if (!file) throw new Error("SIM_MINSWAP_DEPLOYMENT must name the devnet pool's deployment JSON");
  const dex = new MinswapDevnet({ provider: chain.provider, network: chain.network, networkId: 0 }, JSON.parse(readFileSync(file, "utf8")) as MinswapDeployment);
  const aToB = round % 2 === 0; // buy tUSD, then sell it back, so the price moves both ways
  const amountIn = aToB ? 100n * ADA : 40n * ADA;
  const placed = await dex.placeSwapOrder(wallet, { assetB: tusd, aToB, amountIn, minimumReceive: 1n });
  const hash = await send(chain, wallet, placed.built);
  const order = await dex.fetchOrder({ txHash: hash, outputIndex: placed.built.outputs.find((o) => o.label === "order")!.outputIndex });
  await send(chain, wallet, (await dex.batchOne(wallet, order, { datums: RETURN_DATUMS, validForMs: 20_000 })).built);
  say(`devnet swap ${aToB ? "ADA to tUSD" : "tUSD to ADA"}, ${amountIn / ADA} in, executed`);
}

// --- Preprod swaps --------------------------------------------------------------

type KoiosUtxo = { tx_hash: string; inline_datum?: { value: { fields: { int: number }[] } }; asset_list?: { policy_id: string; asset_name: string; quantity: string }[] };

/** Places a Minswap V2 swap order against our pool; its batcher executes it later. */
async function preprodSwap(chain: Chain, wallet: MeshWallet, aToB: boolean, amountIn: bigint): Promise<void> {
  const me = await wallet.getChangeAddress();
  const { pubKeyHash, stakeCredentialHash } = deserializeAddress(me);
  const addr = {
    constructor: 0,
    fields: [
      { constructor: 0, fields: [{ bytes: pubKeyHash }] },
      { constructor: 0, fields: [{ constructor: 0, fields: [{ constructor: 0, fields: [{ bytes: stakeCredentialHash }] }] }] },
    ],
  };
  const noDatum = { constructor: 0, fields: [] };
  // The pool is read through the chain provider (Koios, or Blockfrost when Koios's free limit is reached).
  const id = readIdentity();
  if (!id?.venues) throw new Error("AGENT_VAULT_PARAMS must name deployments/preprod.json (its venues)");
  const { pool } = await venuesFromDeployment(chain, id.venues, PREPROD_TUSD, { ...process.env, AGENT_SUNDAE: "preprod" }).pools.minswap!();
  const quote = poolOut(pool, aToB, amountIn);
  const minRecv = (quote * 98n) / 100n;
  const BATCHER = 2_000_000n, DEPOSIT = 2_000_000n, TIP = 300_000n;
  const datum: Record<string, unknown> = {
    constructor: 0,
    fields: [
      { constructor: 0, fields: [{ bytes: pubKeyHash }] },
      addr, noDatum, addr, noDatum,
      { constructor: 0, fields: [{ bytes: MS_LP.policy }, { bytes: MS_LP.name }] },
      { constructor: 0, fields: [{ constructor: aToB ? 1 : 0, fields: [] }, { constructor: 0, fields: [{ int: Number(amountIn) }] }, { int: Number(minRecv) }, { constructor: 0, fields: [] }] },
      { int: Number(BATCHER) },
      { constructor: 0, fields: [{ list: [{ int: Math.floor(Date.now() / 1000) * 1000 + 30 * 60 * 1000 }, { int: Number(TIP) }] }] },
    ],
  };
  const value: Record<string, bigint> = { lovelace: BATCHER + DEPOSIT + (aToB ? amountIn : 0n) };
  if (!aToB) value[PREPROD_TUSD.policy + PREPROD_TUSD.name] = amountIn;
  const built = await new TxBuilder({ network: "preprod", provider: chain.provider }).build(
    [output({
      address: serializeAddressObj(scriptAddress(MS_ORDER_HASH, stakeCredentialHash, false), 0),
      value,
      datum: { type: "inline", data: jsonToData(datum as never) },
      label: "order",
    })],
    { payer: wallet },
  );
  const hash = await send(chain, wallet, built);
  say(`preprod swap order ${aToB ? "ADA to tUSD" : "tUSD to ADA"}: ${amountIn} in, min ${minRecv} out, tx ${hash}`);
}

// --- Rounds ---------------------------------------------------------------------

async function round(chain: Chain, wallet: MeshWallet, n: number, bookOnly = false): Promise<void> {
  const id = readIdentity();
  const me = deserializeAddress(await wallet.getChangeAddress()).pubKeyHash;
  if (id) {
    const scripts = vaultScripts(id.vault, chain.networkId);
    const tusd = chain.devnet ? { policy: id.vault.tokenPolicy, name: id.vault.tokenName } : PREPROD_TUSD;
    const ctx: HandoffContext = { provider: chain.provider, network: chain.network, wallet };
    const hashes = await postCrossedOrders(ctx, scripts.orderBookAddress, tusd, me);
    say(`posted crossed order_book orders: ${hashes.join(", ")}`);
  } else {
    say("no AGENT_VAULT_PARAMS: skipping order_book orders");
  }
  if (bookOnly) return;
  if (chain.devnet) {
    const tusd = id ? { policy: id.vault.tokenPolicy, name: id.vault.tokenName } : null;
    if (!tusd) throw new Error("devnet swaps need AGENT_VAULT_PARAMS for the tUSD asset");
    await devnetSwap(chain, wallet, tusd, n);
  } else {
    await preprodSwap(chain, wallet, n % 2 === 0, n % 2 === 0 ? 3n * ADA : 1_500_000n);
  }
}

async function main(): Promise<void> {
  for (const path of ["../.env", ".env.local", ".env"]) if (existsSync(path)) loadDotenv({ path, override: false });
  const args = process.argv.slice(2);
  const once = args.includes("--once");
  const at = args.indexOf("--interval");
  const seconds = at >= 0 ? Number(args[at + 1]) : 120;
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("--interval takes seconds > 0");
  const chain = await chainFromEnv();
  const wallet = await loadWallet(chain);
  say(`${chain.devnet ? "devnet" : "preprod"}, wallet ${await wallet.getChangeAddress()}`);
  const sell = args.indexOf("--sell-ada");
  if (sell >= 0) {
    if (chain.devnet) throw new Error("--sell-ada is for preprod");
    await preprodSwap(chain, wallet, true, BigInt(args[sell + 1]!) * ADA);
    return;
  }
  for (let n = 0; ; n++) {
    try {
      await round(chain, wallet, n, args.includes("--book-only"));
    } catch (e) {
      say(`round ${n} failed: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
      if (once) process.exitCode = 1;
    }
    if (once) return;
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
