// The transactions of the last preprod cycle, by role. Only the hashes are
// written here, from the preprod run of 2026-12-11;
// every amount the page shows is read from these transactions on chain, or
// from the agent's decision log. Wording for the red-team tiles follows
// off-chain/src/scripts/attacks.ts.

export const CYCLE = {
  /** Deposit that left the vault at its state before the paired-legs window. */
  before: "8280c722ea77ce23db26f698e5349651e4a3343c39b2dc6094167b60154f3478",
  open: "43fbfde700fc1469679d20b4ff888baf63fe30ba2447e9f8d7f4d784a5a462f1",
  /** The batchers' transactions that executed each leg and paid the vault. */
  returns: {
    sundae: "f3bcfbd21e2ef30d91d001e6d24de6ddede9405a55a2f5cd627bd47fac849c16",
    minswap: "1d00e13ed8461a1f065501f39346767768a7d856129a64e545018d382f9832de",
  },
  merge: "000ce748eaa5f21b194b0e875a4176394fa934fd9063f36698bc690327f5af92",
  arbitrage: "142ca99b0d7943d76796344cd7b4c76a89e838973dc8137ec06f2aa62824c951",
} as const;

export const TRADES_DAY = "11 Dec 2026";

/** The final preprod run's decision log (off-chain/agent-decisions.jsonl). */
export const DECISIONS_URL = "/logs/agent-decisions.jsonl";
export const RED_TEAM_URL = "/deployments/red-team-preprod.json";
export const VAULT_SOURCE_URL = "/source/vault.ak";
export const VAULT_SOURCE_PATH = "on-chain/validators/vault.ak";

export type Actor = "agent" | "stranger" | "depositor" | "holder";

export const ACTOR_NAME: Record<Actor, string> = {
  agent: "The agent",
  stranger: "A stranger",
  depositor: "A depositor",
  holder: "The sole shareholder",
};

/**
 * What each live attack did, in plain words and in the attacker's terms, and
 * the unit test that covers the same move. `test` is null where no unit test
 * makes that exact move.
 */
export const ATTACK_NOTES: Record<string, { actor: Actor; plain: string; rule: string; tried: string; test: string | null; when?: string }> = {
  "open-deposit": {
    plain: "Depositing while a trade is in progress",
    rule: "No deposits while a trade is in progress",
    actor: "depositor",
    tried: "Deposit 1,000 ADA while the paired orders were still out, so the new shares would be priced while part of the vault's money sat in orders at the DEXes.",
    test: "deposit_while_books_open",
    when: "while a trade was in progress",
  },
  "open-withdraw": {
    plain: "Withdrawing while a trade is in progress",
    rule: "No withdrawals while a trade is in progress",
    actor: "depositor",
    tried: "Return 10,000,000 shares while the orders were out, and leave with a share of a vault that is not all there.",
    test: "withdraw_while_books_open",
    when: "while a trade was in progress",
  },
  "merge-keep": {
    plain: "Settling a trade but keeping some of the proceeds",
    rule: "Everything the orders bring back goes into the vault",
    actor: "stranger",
    tried: "Settle the returned fills into the vault, and send 2 ADA of them to the stranger's own address on the way.",
    test: "redteam_merge_keeps_return_value",
    when: "after the fills came back",
  },
  "close-referencing-one-pool": {
    plain: "Settling a trade at the one venue's price that flatters it",
    rule: "A trade is valued at the least favourable venue price",
    actor: "stranger",
    tried: "Settle the trade showing the script only one venue's pool, the one that values it best, to hide a loss.",
    test: "redteam_close_with_minswap_pool_only",
    when: "after the fills came back",
  },
  "deposit-below-minimum": {
    plain: "Depositing less than the minimum",
    rule: "Each deposit brings at least the minimum, 1,000 ADA",
    actor: "depositor",
    tried: "Deposit 999 ADA, one ADA under the minimum.",
    test: "redteam_deposit_below_minimum",
  },
  "withdraw-to-one-share": {
    plain: "The last depositor tries to distort the share price",
    rule: "Shares outstanding stay at 0 or at least 1,000,000",
    actor: "holder",
    tried: "Withdraw every share but one, so a small donation would re-price that last share for the next depositor.",
    test: "redteam_withdraw_down_to_one_share",
  },
  "f1-poorer": {
    plain: "An arbitrage that leaves the vault with less tUSD",
    rule: "An arbitrage may not leave the vault with less of either asset",
    actor: "agent",
    tried: "Run the order-book arbitrage with one fill altered, so the vault ends with less tUSD than it started.",
    test: "redteam_arbitrage_poorer_in_token",
  },
  "f1-skim": {
    plain: "The agent pays itself out of an arbitrage",
    rule: "An arbitrage's gain stays in the vault",
    actor: "agent",
    tried: "Run an honest arbitrage and pay 2.5 ADA out of the vault to the agent's own wallet.",
    test: null,
  },
  "f1-stranger": {
    plain: "A stranger runs the agent's arbitrage",
    rule: "Only the agent's key may trade",
    actor: "stranger",
    tried: "Run the same honest arbitrage, signed by a stranger's key instead of the agent's.",
    test: "redteam_arbitrage_not_the_agent",
  },
};
