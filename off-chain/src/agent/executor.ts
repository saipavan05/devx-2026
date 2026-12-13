// Executor: turns a Decision into a submitted, confirmed transaction through handoff.ts.
import { readFileSync } from "node:fs";
import { deserializeAddress, MeshWallet, type UTxO } from "@meshsdk/core";
import { parse as parseEnv } from "dotenv";
import type { Chain } from "./config.js";
import { type PoolFetchers, poolsFirst } from "../dex/pools.js";
import { type SundaeDeployment, SUNDAE_PREPROD, sundaeCancelSpend, sundaeLeg } from "../dex/sundae.js";
import type { BookFill, HandoffVault, LegSpec, LegSpend } from "../handoff.js";
import type { AssetClass } from "../vault.js";
import type { Decision, Fill, Leg, OutRef } from "./types.js";

export interface Executor {
  /** Build, sign and submit; returns the tx hash once it is confirmed. */
  execute(decision: Exclude<Decision, { kind: "none" }>): Promise<string>;
}

/** Where a venue's legs sit, and how a live one is cancelled by the vault. */
export type VenueRoute =
  | { kind?: "minswap"; address: string; lpAsset: AssetClass; cancelSpend: (leg: UTxO) => Promise<LegSpend> }
  | { kind: "sundae"; address: string; deployment: SundaeDeployment; cancelSpend: (leg: UTxO) => Promise<LegSpend> };

/**
 * The SundaeSwap v4 route: legs at its order script (at `address` when given,
 * e.g. with the vault's stake part), cancelled through the vault's withdraw path.
 */
export function sundaeRoute(deployment: SundaeDeployment = SUNDAE_PREPROD, networkId: 0 | 1 = 0, address?: string): VenueRoute {
  return {
    kind: "sundae",
    address: address ?? sundaeLeg({ adaIn: true, amount: 0n, minimumReceive: 0n }, deployment, networkId).venueAddress,
    deployment,
    cancelSpend: async (leg) => sundaeCancelSpend(leg, deployment),
  };
}

/** A route per venue kind the strategy names; any Minswap V2-style order script can stand behind one. */
export type Routes = { minswap?: VenueRoute; sundae?: VenueRoute };

const sameRef = (u: UTxO, r: OutRef) => u.input.txHash === r.txHash && u.input.outputIndex === r.index;

/**
 * Agent wallet from a mnemonic held in an env var. AGENT_MNEMONIC_ENV names the
 * variable; AGENT_ENV_FILE, if set, is a dotenv file that may hold it. The words
 * are never logged.
 */
export async function walletFromEnv(chain: Chain, env = process.env): Promise<MeshWallet> {
  const name = env.AGENT_MNEMONIC_ENV;
  if (!name) throw new Error("AGENT_MNEMONIC_ENV (the name of the variable holding the mnemonic) is not set");
  const fromFile = env.AGENT_ENV_FILE ? parseEnv(readFileSync(env.AGENT_ENV_FILE)) : {};
  const words = (env[name] ?? fromFile[name] ?? "").trim().split(/[\s,]+/).filter(Boolean);
  if (words.length === 0) throw new Error(`${name} is empty or missing`);
  const wallet = new MeshWallet({
    networkId: chain.networkId,
    fetcher: chain.provider,
    submitter: chain.provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  return wallet;
}

/**
 * Minswap route from AGENT_MINSWAP_ORDER_ADDRESS and AGENT_MINSWAP_LP ("policy.name").
 * Cancelling needs the venue's cancel script reference, which only a deployment
 * object can supply, so the CLI route refuses it. AGENT_SUNDAE=preprod adds the
 * SundaeSwap route.
 */
export function routesFromEnv(env = process.env): Routes {
  const sundae = env.AGENT_SUNDAE === "preprod" ? { sundae: sundaeRoute() } : {};
  const address = env.AGENT_MINSWAP_ORDER_ADDRESS;
  const [policy, name] = (env.AGENT_MINSWAP_LP ?? "").split(".");
  if (!address || !policy || name === undefined) return sundae;
  return {
    ...sundae,
    minswap: {
      address,
      lpAsset: { policy, name },
      cancelSpend: async () => {
        throw new Error("cancel of a Minswap leg needs the venue's cancel script reference");
      },
    },
  };
}

/** How long an Open stays valid from the chain tip (the vault allows 15 minutes). */
const OPEN_VALID_MS = 5 * 60_000;

export class ChainExecutor implements Executor {
  /** `vault` is built with the agent wallet; `routes` has the venues the agent may use. */
  constructor(
    private readonly vault: HandoffVault,
    private readonly provider: Chain["provider"],
    private readonly agentKeyHash: string,
    private readonly routes: Routes,
    /** Live pool fetchers; Open then prices against the first leg's pool first. */
    private readonly pools?: PoolFetchers,
  ) {}

  static keyHashOf(address: string): string {
    return deserializeAddress(address).pubKeyHash;
  }

  async execute(d: Exclude<Decision, { kind: "none" }>): Promise<string> {
    const built = await this.build(d);
    await built.sign();
    await built.submit();
    await this.confirm(built.txHash, built.inputs);
    return built.txHash;
  }

  private async build(d: Exclude<Decision, { kind: "none" }>) {
    switch (d.kind) {
      case "arbitrage":
        return this.vault.arbitrage(this.agentKeyHash, await this.fills(d.fills));
      case "open": {
        const legs = d.legs.map((l) => this.leg(l));
        if (this.pools) this.vault.usePools(poolsFirst(this.pools, d.legs[0]!.venue));
        // Validity counts from the last block, which on preprod can be a minute
        // old: 60 s let the node drop the Open before a block took it.
        return (await this.vault.open(this.agentKeyHash, legs, { windowEnd: d.windowEnd, validForMs: OPEN_VALID_MS })).built;
      }
      case "merge":
        return this.vault.merge();
      case "cancel": {
        const live = [];
        for (const route of Object.values(this.routes)) {
          live.push(...(await Promise.all((await this.vault.fetchLegs(route.address)).map(route.cancelSpend))));
        }
        return this.vault.cancel(live, { agent: this.agentKeyHash }, await this.vault.fetchReturns());
      }
    }
  }

  /** Order_book fills: the order's lovelace and tUSD change, opposite to the vault's. */
  private async fills(fills: readonly Fill[]): Promise<BookFill[]> {
    const orders = await this.vault.fetchBookOrders();
    return fills.map((f) => {
      const order = orders.find((u) => sameRef(u, f.order));
      if (!order) throw new Error(`order ${f.order.txHash}#${f.order.index} is gone`);
      // The vault sells ADA to the order (it gains ADA, loses tUSD), or buys it.
      return f.side === "sellAda" ? { order, dA: f.ada, dU: -f.usd } : { order, dA: -f.ada, dU: f.usd };
    });
  }

  private route(venue: "minswap" | "sundae"): VenueRoute {
    const r = this.routes[venue];
    if (!r) throw new Error(`no route for venue ${venue}`);
    return r;
  }

  private leg(l: Leg): LegSpec {
    const route = this.route(l.venue);
    if (route.kind === "sundae") {
      const leg = sundaeLeg({ adaIn: l.direction === "adaToUsd", amount: l.offer, minimumReceive: l.minReceive, budget: l.batcherFee }, route.deployment);
      return { ...leg, venueAddress: route.address };
    }
    return {
      venueAddress: route.address,
      lpAsset: route.lpAsset,
      adaIn: l.direction === "adaToUsd",
      amount: l.offer,
      minimumReceive: l.minReceive,
      batcherFee: l.batcherFee,
      expiry: l.expiry,
    };
  }

  /**
   * Confirmed once the vault's address lists the transaction's output and no
   * address lists its inputs any more, so the next build sees the new state
   * and the wallet's own change.
   */
  private async confirm(txHash: string, inputs: readonly { txHash: string; outputIndex: number; address: string }[], timeoutMs = 180_000): Promise<void> {
    const gone = async (i: (typeof inputs)[number]) =>
      !(await this.provider.fetchAddressUTxOs(i.address)).some((u) => u.input.txHash === i.txHash && u.input.outputIndex === i.outputIndex);
    // The wallet reads its UTxOs through its own query, which can lag the others.
    const payer = this.vault.payer as { getUtxos?: () => Promise<UTxO[]> };
    const spentByWallet = async () => {
      const own = payer.getUtxos ? await payer.getUtxos() : [];
      return own.some((u) => inputs.some((i) => i.txHash === u.input.txHash && i.outputIndex === u.input.outputIndex));
    };
    const listed = async () =>
      (await this.provider.fetchUTxOs(txHash)).length > 0 &&
      (await this.provider.fetchAddressUTxOs(this.vault.scripts.vaultAddress)).some((u) => u.input.txHash === txHash) &&
      (await Promise.all(inputs.map(gone))).every(Boolean) &&
      !(await spentByWallet());
    for (const end = Date.now() + timeoutMs; Date.now() < end; await new Promise((r) => setTimeout(r, 2000))) {
      try {
        if (await listed()) return;
      } catch {
        // not indexed yet
      }
    }
    throw new Error(`tx ${txHash} was not confirmed in time`);
  }

}
