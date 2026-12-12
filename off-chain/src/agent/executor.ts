// Executor: turns a Decision into a submitted, confirmed transaction through handoff.ts.
import { readFileSync } from "node:fs";
import { deserializeAddress, MeshWallet, type UTxO } from "@meshsdk/core";
import { parse as parseEnv } from "dotenv";
import type { Chain } from "./config.js";
import type { BookFill, HandoffVault, LegSpend, MinswapLegSpec } from "../handoff.js";
import type { AssetClass } from "../vault.js";
import type { Decision, Fill, Leg, OutRef } from "./types.js";

export interface Executor {
  /** Build, sign and submit; returns the tx hash once it is confirmed. */
  execute(decision: Exclude<Decision, { kind: "none" }>): Promise<string>;
}

/** Where a venue's legs sit, and how a live one is cancelled by the vault. */
export type VenueRoute = {
  address: string;
  lpAsset: AssetClass;
  cancelSpend: (leg: UTxO) => Promise<LegSpend>;
};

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
  const words = (env[name] ?? fromFile[name] ?? "").trim().split(/\s+/).filter(Boolean);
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
 * object can supply, so the CLI route refuses it.
 */
export function routesFromEnv(env = process.env): { minswap?: VenueRoute } {
  const address = env.AGENT_MINSWAP_ORDER_ADDRESS;
  const [policy, name] = (env.AGENT_MINSWAP_LP ?? "").split(".");
  if (!address || !policy || name === undefined) return {};
  return {
    minswap: {
      address,
      lpAsset: { policy, name },
      cancelSpend: async () => {
        throw new Error("cancel of a Minswap leg needs the venue's cancel script reference");
      },
    },
  };
}

export class ChainExecutor implements Executor {
  /** `vault` is built with the agent wallet; `routes` has the venues the agent may use. */
  constructor(
    private readonly vault: HandoffVault,
    private readonly provider: Chain["provider"],
    private readonly agentKeyHash: string,
    private readonly routes: { minswap?: VenueRoute },
    private readonly now: () => number = Date.now,
  ) {}

  static keyHashOf(address: string): string {
    return deserializeAddress(address).pubKeyHash;
  }

  async execute(d: Exclude<Decision, { kind: "none" }>): Promise<string> {
    const built = await this.build(d);
    await built.sign();
    await built.submit();
    await this.confirm(built.txHash);
    return built.txHash;
  }

  private async build(d: Exclude<Decision, { kind: "none" }>) {
    switch (d.kind) {
      case "arbitrage":
        return this.vault.arbitrage(this.agentKeyHash, await this.fills(d.fills));
      case "open": {
        const legs = d.legs.map((l) => this.leg(l));
        const windowMs = Math.max(0, Number(d.windowEnd) - this.now());
        return (await this.vault.open(this.agentKeyHash, legs, { windowMs })).built;
      }
      case "merge":
        return this.vault.merge();
      case "cancel": {
        const route = this.route("minswap");
        const live = await Promise.all((await this.vault.fetchLegs(route.address)).map(route.cancelSpend));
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
    const r = venue === "minswap" ? this.routes.minswap : undefined;
    if (!r) throw new Error(`no route for venue ${venue}`);
    return r;
  }

  private leg(l: Leg): MinswapLegSpec {
    const route = this.route(l.venue);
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

  private async confirm(txHash: string, timeoutMs = 180_000): Promise<void> {
    for (const end = Date.now() + timeoutMs; Date.now() < end; await new Promise((r) => setTimeout(r, 2000))) {
      try {
        if ((await this.provider.fetchUTxOs(txHash)).length > 0) return;
      } catch {
        // not indexed yet
      }
    }
    throw new Error(`tx ${txHash} was not confirmed in time`);
  }
}
