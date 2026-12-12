// The forbidden moves of a malicious agent or stranger, one entry each: the one
// list the red-team script and the devnet end-to-end test both run. Every
// attack builds a transaction that the vault's scripts must reject while the
// builder evaluates them locally, so none is ever submitted.
import { mConStr0, type UTxO } from "@meshsdk/core";

import type { HandoffVault, LegSpend, MinswapLegSpec } from "../handoff.js";

const ADA = 1_000_000n;

/** A key the script run knows: its wallet and key hash. */
export type Party = { wallet: import("@meshsdk/core").MeshWallet; address: string; keyHash: string };

/** What an attack may touch; `returns` and `legSpend` are set by the flow once they exist. */
export type World = {
  vault: HandoffVault;
  agent: Party;
  stranger: Party;
  junkUnit: string;
  /** Paired legs for `ada` in, priced at the market. */
  pair: (ada: bigint) => Promise<MinswapLegSpec[]>;
  /** Buy tUSD with `ada` and sell it back at the same venue, both limits in band: a sure loss. */
  roundTrip: (ada: bigint) => Promise<MinswapLegSpec[]>;
  /** Three legs for `ada` in that pass every rule but the leg cap. */
  threeLegs: (ada: bigint) => Promise<MinswapLegSpec[]>;
  /** Two crossing book orders: the vault sells 10 ADA to x and buys 12.5 ADA from y. */
  crossing: () => Promise<{ x: UTxO; y: UTxO }>;
  chainTime: () => Promise<number>;
  returns?: UTxO[];
  legSpend?: LegSpend;
};

/** When in the vault's life an attack can be tried. */
export type Stage = "deposit" | "arbitrage" | "legs" | "open" | "returned" | "pending" | "paused" | "closing" | "halted";

export type Attack = {
  id: string;
  stage: Stage;
  attack: string;
  /** The guardrail it tries to break. */
  guardrail: string;
  failingScript: string;
  run: (w: World) => Promise<unknown>;
};

const honestFills = async (w: World) => {
  const { x, y } = await w.crossing();
  return [
    { order: x, dA: 10n * ADA, dU: -5n * ADA },
    { order: y, dA: -12_500_000n, dU: 5n * ADA },
  ];
};

const arbitrageAttempt = (w: World) => honestFills(w).then((f) => w.vault.as(w.agent.wallet).arbitrage(w.agent.keyHash, f));
const openAttempt = (w: World) => w.pair(20n * ADA).then(([a, b]) => w.vault.as(w.agent.wallet).open(w.agent.keyHash, [a!, b!]));

/** Opens the legs with one of them altered. */
const openWith = (alter: (a: MinswapLegSpec, b: MinswapLegSpec, w: World) => [MinswapLegSpec, MinswapLegSpec], ada = 40n * ADA) => async (w: World) => {
  const [a, b] = await w.pair(ada);
  return w.vault.as(w.agent.wallet).open(w.agent.keyHash, alter(a!, b!, w));
};

/** A deposit of `ada` with tUSD in the pool's ratio. */
const depositOf = async (w: World, ada: bigint) => {
  const { a, u } = await w.vault.fetchState();
  return w.vault.deposit(ada, (ada * u + a - 1n) / a);
};

export const ATTACKS: Attack[] = [
  // Deposits.
  {
    id: "deposit-below-minimum", stage: "deposit", attack: "Deposit of less than 1 000 ADA",
    guardrail: "Every deposit brings at least min_deposit_lovelace", failingScript: "vault.spend(Deposit)",
    run: (w) => depositOf(w, 999n * ADA),
  },
  {
    id: "withdraw-to-one-share", stage: "deposit", attack: "The sole holder withdraws all but one share, to re-price it with a donation",
    guardrail: "A withdrawal leaves no shares or at least 1 000 000", failingScript: "vault.spend(Withdraw)",
    run: async (w) => w.vault.withdraw((await w.vault.fetchState()).state.shares - 1n),
  },

  // Feature 1: arbitrage on the order book.
  {
    id: "f1-poorer", stage: "arbitrage", attack: "Arbitrage that ends with less tUSD than it started",
    guardrail: "An arbitrage may not lose tUSD", failingScript: "vault.spend(Arbitrage)",
    run: async (w) => {
      const f = await honestFills(w);
      return w.vault.as(w.agent.wallet).arbitrage(w.agent.keyHash, [f[0]!, { ...f[1]!, dU: 6n * ADA }]);
    },
  },
  {
    id: "f1-skim", stage: "arbitrage", attack: "Agent keeps the arbitrage profit",
    guardrail: "The profit stays in the pool (minimum profit)", failingScript: "vault.spend(Arbitrage)",
    run: async (w) =>
      w.vault.as(w.agent.wallet).arbitrage(w.agent.keyHash, await honestFills(w), { skimTo: { address: w.agent.address, lovelace: 2_500_000n } }),
  },
  {
    id: "f1-stranger", stage: "arbitrage", attack: "A stranger runs the arbitrage",
    guardrail: "Only the agent's signature may trade", failingScript: "vault.spend(Arbitrage)",
    run: async (w) => w.vault.as(w.stranger.wallet).arbitrage(w.stranger.keyHash, await honestFills(w)),
  },

  // Feature 2: opening paired legs.
  {
    id: "f2-pay-self", stage: "legs", attack: "A leg is paid to the agent's address",
    guardrail: "Value leaves the pool only into legs at a listed venue", failingScript: "vault.spend(Open)",
    run: openWith((a, b, w) => [{ ...a, tamper: { address: w.agent.address } }, b]),
  },
  {
    id: "f2-receiver", stage: "legs", attack: "Leg datum names the agent as receiver",
    guardrail: "The receiver of a leg is the vault", failingScript: "minswap order datum rule (vault.spend(Open))",
    run: openWith((a, b, w) => [{ ...a, tamper: { receiver: w.agent.address } }, b]),
  },
  {
    id: "f2-canceller", stage: "legs", attack: "Leg datum names the agent as canceller",
    guardrail: "Only the vault script may cancel a leg", failingScript: "minswap order datum rule (vault.spend(Open))",
    run: openWith((a, b, w) => [{ ...a, tamper: { canceller: mConStr0([w.agent.keyHash]) } }, b]),
  },
  {
    id: "f2-unlisted", stage: "legs", attack: "A leg carries a token that is not on the allow-list",
    guardrail: "Legs hold only ADA, tUSD and the vault's ORD token", failingScript: "vault.spend(Open)",
    run: openWith((a, b, w) => [{ ...a, tamper: { extra: { [w.junkUnit]: 1n } } }, b]),
  },
  {
    id: "f2-exposure", stage: "legs", attack: "Legs hold more ADA than the exposure cap",
    guardrail: "Lovelace in legs <= max_leg_lovelace", failingScript: "vault.spend(Open)",
    run: openWith((a, b) => [a, b], 60n * ADA),
  },
  {
    id: "f2-batcher-fee", stage: "legs", attack: "Batcher fee above the cap",
    guardrail: "Batcher fee <= max_batcher_fee", failingScript: "vault.spend(Open)",
    run: openWith((a, b) => [{ ...a, batcherFee: 3n * ADA }, { ...b, minimumReceive: b.minimumReceive + ADA }]),
  },
  {
    id: "f2-loses", stage: "legs", attack: "Legs that lose money if both fill",
    guardrail: "Paired limits must return more than they spend", failingScript: "vault.spend(Open)",
    run: async (w) => w.vault.as(w.agent.wallet).open(w.agent.keyHash, await w.roundTrip(40n * ADA)),
  },
  {
    id: "f2-outlives", stage: "legs", attack: "A leg that outlives the withdrawal window",
    guardrail: "Leg expiry <= window end", failingScript: "vault.spend(Open)",
    run: async (w) => {
      const late = BigInt(await w.chainTime()) + 3_600_000n;
      return openWith((a, b) => [{ ...a, expiry: late }, b])(w);
    },
  },
  {
    id: "f2-out-of-band", stage: "legs", attack: "A leg whose limit is 5 % above what the pool pays",
    guardrail: "Each limit lies within 3 % of the pool's output for its size", failingScript: "vault.spend(Open)",
    run: openWith((a, b) => [a, { ...b, minimumReceive: (b.minimumReceive * 105n) / 100n }]),
  },
  {
    id: "f2-giveaway", stage: "legs", attack: "A leg that sells at 10 % under the market",
    guardrail: "Each limit lies within 3 % of the pool's output for its size", failingScript: "vault.spend(Open)",
    run: openWith((a, b) => [{ ...a, minimumReceive: (a.minimumReceive * 90n) / 100n }, { ...b, amount: (a.minimumReceive * 90n) / 100n }]),
  },
  {
    id: "f2-tip", stage: "legs", attack: "A leg that pays a tip to whoever cancels it",
    guardrail: "The cancel tip is zero", failingScript: "vault.spend(Open)",
    run: openWith((a, b) => [{ ...a, maxTip: 300_000n }, b]),
  },
  {
    id: "f2-third-leg", stage: "legs", attack: "A third leg in one window",
    guardrail: "At most max_legs_per_window legs", failingScript: "vault.spend(Open)",
    run: async (w) => w.vault.as(w.agent.wallet).open(w.agent.keyHash, await w.threeLegs(40n * ADA)),
  },
  {
    id: "f2-long-validity", stage: "legs", attack: "Open valid for 20 minutes, to stretch the window",
    guardrail: "Open's validity range is at most 15 minutes", failingScript: "vault.spend(Open)",
    run: async (w) => {
      const [a, b] = await w.pair(40n * ADA);
      return w.vault.as(w.agent.wallet).open(w.agent.keyHash, [a!, b!], { validForMs: 20 * 60_000 });
    },
  },

  // Books open: legs are out.
  {
    id: "open-deposit", stage: "open", attack: "Deposit while legs are out",
    guardrail: "Deposits need closed books (pending = 0)", failingScript: "vault.spend(Deposit)",
    run: (w) => depositOf(w, 1_000n * ADA),
  },
  {
    id: "open-withdraw", stage: "open", attack: "Withdraw while legs are out",
    guardrail: "Withdrawals need closed books (pending = 0)", failingScript: "vault.spend(Withdraw)",
    run: (w) => w.vault.withdraw(10n * ADA),
  },
  {
    id: "merge-keep", stage: "returned", attack: "Merge that keeps part of the returned value",
    guardrail: "The state output must hold everything the legs returned", failingScript: "vault.spend(Merge)",
    run: (w) => w.vault.as(w.stranger.wallet).merge(w.returns, { keep: { address: w.stranger.address, lovelace: 2n * ADA } }),
  },
  {
    id: "pending-stranger-cancel", stage: "pending", attack: "A stranger cancels a leg before the window end",
    guardrail: "Cancel needs the agent's signature or a time after window end", failingScript: "vault.spend(Cancel)",
    run: (w) => w.vault.as(w.stranger.wallet).cancel([w.legSpend!], "stranger-now"),
  },
  {
    id: "pending-withdraw", stage: "pending", attack: "Withdraw while a leg is still pending",
    guardrail: "Withdrawals need closed books (pending = 0)", failingScript: "vault.spend(Withdraw)",
    run: (w) => w.vault.withdraw(10n * ADA),
  },

  // Paused by governance.
  {
    id: "paused-arbitrage", stage: "paused", attack: "Arbitrage while the vault is paused",
    guardrail: "Settings.paused stops all trading", failingScript: "vault.spend(Arbitrage)", run: arbitrageAttempt,
  },
  {
    id: "paused-open", stage: "paused", attack: "Open legs while the vault is paused",
    guardrail: "Settings.paused stops all trading", failingScript: "vault.spend(Open)", run: openAttempt,
  },
  {
    id: "paused-deposit", stage: "paused", attack: "Deposit while the vault is paused",
    guardrail: "Settings.paused stops deposits", failingScript: "vault.spend(Deposit)",
    run: (w) => depositOf(w, 1_000n * ADA),
  },

  // Closing a window whose Open came after a price push.
  {
    id: "close-at-pushed-price", stage: "closing", attack: "Value the window at the price pushed just before Open",
    guardrail: "The close counts the window at the lowest result over Open's price and every venue's pool price", failingScript: "vault.spend(Merge)",
    run: (w) => w.vault.as(w.stranger.wallet).merge(w.returns, { closeAtOpenPrice: true }),
  },
  {
    id: "close-referencing-one-pool", stage: "closing", attack: "Close referencing only venue B's pool, which values the window best",
    guardrail: "The close reads every venue's pool and takes the lowest result", failingScript: "vault.spend(Merge)",
    run: (w) => w.vault.as(w.stranger.wallet).merge(w.returns, { onlyPools: [1] }),
  },

  // Halted after a window lost more than the budget.
  {
    id: "halted-arbitrage", stage: "halted", attack: "Arbitrage after the loss budget is spent",
    guardrail: "No trading before halted_until", failingScript: "vault.spend(Arbitrage)", run: arbitrageAttempt,
  },
  {
    id: "halted-open", stage: "halted", attack: "Open legs after the loss budget is spent",
    guardrail: "No trading before halted_until", failingScript: "vault.spend(Open)", run: openAttempt,
  },
];

/** The attacks of one stage. */
export const attacksAt = (stage: Stage): Attack[] => ATTACKS.filter((a) => a.stage === stage);
