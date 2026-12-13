// The preprod trades the page shows, by role. Only hashes are written here, with
// the one figure the agent's log cannot give (LATEST.settled); every other
// amount is read from these transactions on chain, or from the agent's
// decision log. Wording for the red-team tiles follows
// off-chain/src/scripts/attacks.ts.

export type CycleRecord = {
  day: string;
  /** The agent's decision log for these trades, as served. */
  log: string;
  /** The transaction whose vault output is the state before the first trade. */
  before: string;
  open: string;
  /** The batchers' transactions that executed each leg and paid the vault. */
  returns: { sundae: string; minswap: string };
  merge: string;
  arbitrage: string;
  /** The arbitrage came before the paired trade. */
  arbFirst: boolean;
  /** The vault after the merge, where the log ends before it. */
  settled?: { lovelace: bigint; token: bigint };
};

/** The final preprod run of 11 Dec (dev-docs/progress/preprod-final.md): the film and the history. */
export const CYCLE: CycleRecord = {
  day: "11 Dec 2026",
  log: "/logs/agent-decisions.jsonl",
  before: "8280c722ea77ce23db26f698e5349651e4a3343c39b2dc6094167b60154f3478",
  open: "43fbfde700fc1469679d20b4ff888baf63fe30ba2447e9f8d7f4d784a5a462f1",
  returns: {
    sundae: "f3bcfbd21e2ef30d91d001e6d24de6ddede9405a55a2f5cd627bd47fac849c16",
    minswap: "1d00e13ed8461a1f065501f39346767768a7d856129a64e545018d382f9832de",
  },
  merge: "000ce748eaa5f21b194b0e875a4176394fa934fd9063f36698bc690327f5af92",
  arbitrage: "142ca99b0d7943d76796344cd7b4c76a89e838973dc8137ec06f2aa62824c951",
  arbFirst: false,
};

/** The live trades of 13 Dec (off-chain/agent-preprod-live.jsonl): the hero's replay. */
export const LATEST: CycleRecord = {
  day: "13 Dec 2026",
  log: "/logs/agent-preprod-live.jsonl",
  before: "0ebb0f48d564224490fd3e4a0cc566f902c3ac518f266d2c239991ca50dbdf05",
  arbitrage: "3bda5f2a21a45c219abb645dc47adf252f43e21aff5d823c00da8d18fbf660b5",
  open: "6fa62356fa77d0c6a7e6c85ad2c4fe8a6a13428ce1b508fafe92045b4cdd7aa8",
  returns: {
    sundae: "aaf2afdbd73bddecc04c9b337ebdb061a1b7916d6e0b171196d9a93993772efd",
    minswap: "86007aa189b7cbbeb070933682bf61e9afdafe3517969c7339541e954a49cc4c",
  },
  merge: "cce25c92ff1e4cccb1f4461fd7f419ff00eae8501b8440b0b704a69c18e49f19",
  arbFirst: true,
  // Vault output 0 of the merge, read on preprod; the log stops at the merge.
  settled: { lovelace: 19_890_140_887n, token: 9_373_667_557n },
};

/** The team simulator's two sales into its Minswap pool that opened the 13 Dec gap. */
export const SIM_SALES = [
  { label: "Simulator sale, 300 ADA", hash: "cb70b0aabe8b065509c937fa9549f71906bb8cc3ff401cc227a013b8c31cfd74" },
  { label: "Simulator sale, 320 ADA", hash: "9ef64ff1dd243b9da744a2e9caa4a92ab92b029d5cacbf54e0de628f30599bbf" },
] as const;

export const TRADES_DAY = CYCLE.day;

/** The final 11 Dec run's decision log (off-chain/agent-decisions.jsonl). */
export const DECISIONS_URL = CYCLE.log;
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
    tried: "Return 10 shares while the orders were out, and leave with a share of a vault that is not all there.",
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
    rule: "Shares outstanding stay at 0 or at least 1",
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
