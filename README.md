# Handoff Protocol

A guarded vault on Cardano. Depositors pool ADA and a test token, tUSD, a
trading agent trades the pool, and the vault's script, not the agent, enforces
the limits on every trade.

**Live demo:** <https://handoff-protocol.vercel.app>, reading the deployed
vault on Cardano preprod. All amounts on preprod are test tokens.

**Demo video:** <https://handoff-protocol.vercel.app/handoff-protocol-pitch.mp4>
(about six minutes, with subtitles). The slides are in
[pitch/handoff-protocol-pitch.pdf](pitch/handoff-protocol-pitch.pdf), and the
presentation for the live session is
[pitch/handoff-protocol-presentation.pdf](pitch/handoff-protocol-presentation.pdf).

## Why it matters

- **Holders take part in strategies they could not run alone.** Arbitrage
  across DEXes needs bots, funds in the right place and constant watching.
  Here holders pool their funds and one agent trades for all of them. Every
  share is the same slice of the pool, so a gain is shared by every holder.
- **The agent can trade the pool but cannot take it.** Every order pays back
  only to the vault, the orders out at once are capped in size and priced
  within a band of the venues' own pool prices, an arbitrage must leave the
  pool no poorer, and once a period's losses pass the loss budget, trading
  halts until the period ends. An agent that is wrong, or whose key
  is stolen, can still trade badly within these limits, but it cannot move
  vault value to itself or to an unapproved place.
- **Cardano's DEXes gain an active trader.** Buying ADA where it is cheap and
  selling it where it is dear brings the venues' prices closer, and two
  crossing orders on the order book are filled in one transaction. This is
  the work of a market maker, funded by many holders together.
- **The same guardrails can hold an AI model.** The agent in this repository
  is rule-based, and its decision step is a single interface, so a language
  model could take its place behind the same on-chain limits. That call is
  synchronous today, so a model behind it would need an asynchronous version
  of the interface.

Note: On the preprod demo one test key is the agent, the Settings operator
and the fee recipient, and Settings changes apply at once, so whoever holds
that key could also change the limits. Separate keys and a real wait before
changes apply are part of the path to mainnet
([decisions and limitations](docs/decisions-and-limitations.md)). Both
trading features ran on preprod and made a profit, but the price gap exists
because we created the test token and both pools, and the crossing orders
were posted by our own market simulator, so the gains are not a market
finding. [Results on preprod](#results-on-preprod) gives the transactions.

## At a glance

- **Problem.** An automated trader, whether a bot or an AI model, needs
  access to a pool of funds to be useful. Giving it a key to the funds means
  trusting the code, the model and the key holder together.
- **Approach.** The pool sits at a script address. The agent signs trades,
  but the script checks every trade against rules stored in a governed
  Settings record: where value may go, at what prices, how much at once, and
  how much may be lost per period. There is no outside price oracle; prices are
  read from the venues' own pool UTxOs.
- **What was built.** An Aiken vault validator and order-book validator, a
  TypeScript off-chain library and agent, a devnet test suite that includes
  30 attacks, a preprod deployment, and a web frontend that reads the live
  vault.
- **What it shows.** Two features run on preprod: an atomic arbitrage
  between two order-book orders, and a pair of limit orders at two batcher
  DEXes whose paired limits guarantee no loss if both fill. The nine attacks
  tried against the final deployed vault were all refused by its script. A
  rehearsal deployment of an earlier script let one of them through; the
  final script adds the share floor that refuses it.
- **Maturity.** This is a hackathon prototype on preprod. It has not been
  audited, the Settings change delay on preprod is zero, and the agent is
  rule-based. The known limits and the path to mainnet are in
  [docs/decisions-and-limitations.md](docs/decisions-and-limitations.md).

## How it works

Depositors deposit ADA and tUSD in the vault's current ratio and receive
shares (`HPS`). They withdraw in kind by burning shares, like liquidity
shares on a DEX. One thread token marks the vault's state UTxO, which holds
the pool.

The operator owns a Settings record, built on Input Output's
contracts-library. It
names the agent's key and sets every limit: approved venues, allowed assets,
exposure caps, the price band, window lengths, the loss budget, the deposit
minimum and cap, and the management fee. Settings change only through the
library's Propose and Apply steps.

**Feature 1: atomic order-book arbitrage.** Outside traders post two-way
orders on the `order_book` validator. When two orders cross, the agent takes
both in one transaction. The vault checks only the result: the pool must end
with no less of either asset and with at least the minimum profit in one of
them. The agent's own wallet pays the transaction fee.

**Feature 2: paired legs at Minswap V2 and SundaeSwap.** These DEXes execute
through batchers, so a trade there is not atomic. The agent opens a window
with two limit orders ("legs"), one at each venue. The script checks that:

- each leg goes to an approved venue and names the vault as receiver and
  canceller;
- each limit lies within 3 % of what that venue's pool would pay for the
  leg's size;
- if both legs fill at their limits, the pool loses nothing and gains at
  least the minimum profit;
- the legs together stay within the exposure caps, and any expiry they carry
  falls by the window's end, after which anyone may cancel them.

Each leg carries a marker token (`ORD`), so the vault counts open legs
without tracking order references. When the last fill or refund is merged
back, the books close. The window is valued at the lowest of the price
recorded at Open and every venue's pool price at the close, and any loss is
charged to the loss budget for the period (on preprod, 10 ADA per day). A
withdrawal window follows every close.

The full rules are in [spec/vault.md](spec/vault.md) and
[spec/order-book.md](spec/order-book.md).

## Results on preprod

All amounts are taken from the vault's state before and after each step. The
vault held 1,002 ADA (the first deposit of 1,000 ADA and the 2 ADA the state
UTxO keeps) and 480.437484 tUSD, against 1,000,000,000 shares.
[docs/preprod.md](docs/preprod.md) lists every transaction of the deployment.

| Step | Transaction | Vault after |
|---|---|---|
| F2: Open, one SundaeSwap leg and one Minswap leg; at their limits the pair gains at least 6.849529 ADA | [43fbfde7…](https://preprod.cardanoscan.io/transaction/43fbfde700fc1469679d20b4ff888baf63fe30ba2447e9f8d7f4d784a5a462f1) | legs out |
| F2: SundaeSwap fills its leg (2 ADA + 100.502508 tUSD back to the vault) | [f3bcfbd2…](https://preprod.cardanoscan.io/transaction/f3bcfbd21e2ef30d91d001e6d24de6ddede9405a55a2f5cd627bd47fac849c16) | |
| F2: Minswap fills its leg (203.718396 ADA back to the vault) | [1d00e13e…](https://preprod.cardanoscan.io/transaction/1d00e13ed8461a1f065501f39346767768a7d856129a64e545018d382f9832de) | |
| F2: Merge closes the books, loss 0 | [000ce748…](https://preprod.cardanoscan.io/transaction/000ce748eaa5f21b194b0e875a4176394fa934fd9063f36698bc690327f5af92) | 1,009.858121 ADA, 480.939997 tUSD (+7.858121 ADA, +0.502513 tUSD) |
| F1: one transaction sells 38.4 ADA to a bid for 19.2 tUSD and buys 48 ADA from an ask for 19.2 tUSD | [142ca99b…](https://preprod.cardanoscan.io/transaction/142ca99b0d7943d76796344cd7b4c76a89e838973dc8137ec06f2aa62824c951) | 1,019.458121 ADA, 480.939997 tUSD (+9.600000 ADA) |

Both legs of the window returned within about a minute of Open. Shares
outstanding stayed at 1,000,000,000 throughout, so the gain belongs to the
existing shares.

## Guardrails, their rules, tests and preprod evidence

Each row ties one guardrail to its rule in [spec/vault.md](spec/vault.md),
to tests in [on-chain/validators/vault.ak](on-chain/validators/vault.ak), and
to preprod evidence where it exists. A test marked `fail` in Aiken passes only
if the transaction it builds is refused; the names starting with `redteam_`
are attacks. "Red team" entries are attacks evaluated against the live
preprod vault (see [Red team](#red-team)); they were refused at evaluation and
never submitted, so they have no transaction.

| Guardrail | Rule (spec/vault.md) | Tests (vault.ak) | Preprod |
|---|---|---|---|
| An arbitrage ends with no less of either asset and with the minimum profit | Rules, Arbitrage | `arbitrage_ends_richer`, `redteam_arbitrage_poorer_in_lovelace`, `redteam_arbitrage_poorer_in_token`, `redteam_arbitrage_below_min_profit` | F1 [142ca99b…](https://preprod.cardanoscan.io/transaction/142ca99b0d7943d76796344cd7b4c76a89e838973dc8137ec06f2aa62824c951); red team `f1-poorer`, `f1-skim` refused |
| Only the agent's key may trade | Settings, `agent`; Rules, Arbitrage and Open | `redteam_arbitrage_not_the_agent`, `redteam_open_not_the_agent` | red team `f1-stranger` refused |
| Value leaves the vault only into legs at approved venues | Rules, Open 1, 2 and 6 | `open_two_legs`, `redteam_open_leg_at_unapproved_venue`, `redteam_open_side_payment` | F2 Open [43fbfde7…](https://preprod.cardanoscan.io/transaction/43fbfde700fc1469679d20b4ff888baf63fe30ba2447e9f8d7f4d784a5a462f1) |
| Every leg names the vault as receiver and canceller | Rules, Open 1 and 3; Venue adapters | `redteam_open_receiver_not_vault`, `redteam_open_canceller_not_vault`, `redteam_open_sundae_owner_not_vault_rule_lax`, `redteam_open_sundae_destination_not_vault_rule_lax` | Both fills paid the vault: [f3bcfbd2…](https://preprod.cardanoscan.io/transaction/f3bcfbd21e2ef30d91d001e6d24de6ddede9405a55a2f5cd627bd47fac849c16), [1d00e13e…](https://preprod.cardanoscan.io/transaction/1d00e13ed8461a1f065501f39346767768a7d856129a64e545018d382f9832de) |
| If both legs fill at their limits, the pool loses nothing | Rules, Open 5 | `redteam_open_limits_lose_if_both_fill`, `redteam_open_token_side_loses` | F2 Open, at least +6.849529 ADA at the limits |
| Each limit lies within 3 % of the pool's output for the leg's size; every venue's pool is referenced | Rules, Open 4 | `redteam_open_minswap_limit_above_band`, `redteam_open_sundae_limit_above_band`, `redteam_open_sundae_limit_below_band`, `redteam_open_without_pool`, `redteam_open_with_venue_pool_missing` | F2 Open |
| Exposure caps, a batcher-fee cap, at most two legs, no cancel tip | Rules, Open 2, 3 and 6; Venue adapters | `redteam_open_over_lovelace_cap`, `redteam_open_over_token_cap`, `redteam_open_batcher_fee_over_cap`, `redteam_open_third_leg`, `redteam_open_cancel_tip` | Settings in [deployments/preprod.json](deployments/preprod.json): 200 ADA, 100 tUSD, 2.5 ADA, 2 legs |
| Only allowed assets move; the state holds only ADA, tUSD and the thread token | Rules, Open 8; Redeemers | `redteam_open_unlisted_asset`, `redteam_open_leg_with_junk_token`, `redteam_bloat_state_with_junk` | |
| Every leg expires by the window end; anyone may cancel after it | Rules, Open 3; Cancel | `redteam_open_expiry_past_window`, `redteam_cancel_by_stranger_before_window_end`, `cancel_by_anyone_after_window_end` | |
| A window lasts at most `max_window_ms`; Open and closing transactions are valid for at most 15 minutes | Rules, Open 7; Closing the books | `redteam_open_window_too_long`, `redteam_open_long_validity`, `redteam_close_with_long_validity` | |
| The close takes the lowest result over Open's price and every venue's pool price | Rules, Closing the books | `close_with_both_pools_halts`, `redteam_close_at_pushed_open_price`, `redteam_close_with_sundae_pool_only`, `redteam_close_with_minswap_pool_only` | F2 Merge [000ce748…](https://preprod.cardanoscan.io/transaction/000ce748eaa5f21b194b0e875a4176394fa934fd9063f36698bc690327f5af92); red team `close-referencing-one-pool` refused |
| A loss beyond the period budget halts trading to the period's end | Rules, Closing the books | `close_loss_over_budget_halts`, `redteam_close_loss_over_budget_without_halt`, `redteam_open_while_halted`, `redteam_arbitrage_while_halted` | F2 Merge booked a loss of 0 |
| A withdrawal window follows every close | Rules, Closing the books | `redteam_close_without_withdraw_window`, `redteam_open_inside_withdraw_window` | |
| No deposits, withdrawals or fee charges while legs are out | Rules, Deposit, Withdraw and ChargeFees | `deposit_while_books_open`, `withdraw_while_books_open`, `fees_while_books_open` | red team `open-deposit`, `open-withdraw` refused |
| A merge or cancel brings back everything the legs returned | Rules, Cancel and Merge | `redteam_merge_keeps_return_value`, `redteam_merge_keeps_return_token`, `redteam_cancel_returns_less` | red team `merge-keep` refused |
| Every deposit brings at least 1,000 ADA | Rules, Deposit | `deposit_at_minimum`, `redteam_deposit_below_minimum` | first deposit [8280c722…](https://preprod.cardanoscan.io/transaction/8280c722ea77ce23db26f698e5349651e4a3343c39b2dc6094167b60154f3478); red team `deposit-below-minimum` refused |
| Shares outstanding are 0 or at least 1,000,000 | Rules, Deposit and Withdraw | `redteam_withdraw_below_share_floor`, `redteam_withdraw_down_to_one_share`, `redteam_first_deposit_below_share_floor` | red team `withdraw-to-one-share` refused |
| Pausing stops trading and deposits, never withdrawals | Settings, `paused` | `redteam_open_while_paused`, `redteam_arbitrage_while_paused`, `deposit_while_paused`, `withdraw_while_paused_is_allowed` | |
| Settings change only by Propose, then Apply after the delay | Settings; the library's `settings_typed` validator | Devnet: "launches Settings, tUSD, two Minswap pools and the vault, approves the venues by governance, takes the first deposit" in `off-chain/src/handoff.integration.test.ts` | Propose [a200a1c6…](https://preprod.cardanoscan.io/transaction/a200a1c6c1896f8dc88107df69217dfd16858cf74c9853c20984b241d9307898), Apply [c972f5b0…](https://preprod.cardanoscan.io/transaction/c972f5b0298a16daf4313708e931d80f6a77ec048f5dd9cb1b168200a7acec81); the delay on preprod is 0 |

The order book has its own tests in
[on-chain/validators/order_book.ak](on-chain/validators/order_book.ak), for
example `fill_rejects_crossed_prices`, `fill_rejects_foreign_asset_change`
and `close_by_stranger`. The off-chain library mirrors the vault's arithmetic
and is checked against the validator's test vectors in
`off-chain/src/vault.test.ts`.

## Red team

We wrote the attacks once, in `off-chain/src/scripts/attacks.ts`, and run
them in two places.

- **Devnet.** The integration suite on Yaci DevKit runs all 30 attacks
  through a full vault life cycle, including the paused and halted stages.
  Every attack is refused by the vault script
  (`off-chain/src/scripts/red-team.integration.test.ts` and the last test in
  `off-chain/src/handoff.integration.test.ts`). The devnet has no
  SundaeSwap: there feature 2 runs against two private Minswap V2 pools as
  its two venues, so SundaeSwap legs are covered by the Aiken tests and the
  preprod runs only.
- **Preprod.** The same script, run against the final deployed vault at the
  moments the live state allowed, tried 9 attacks: `open-deposit`,
  `open-withdraw`, `merge-keep`, `close-referencing-one-pool`,
  `deposit-below-minimum`, `withdraw-to-one-share`, `f1-poorer`, `f1-skim`
  and `f1-stranger`. The vault script refused all 9. Two stages were skipped,
  with the reasons recorded: `close-at-pushed-price` needs a price push
  staged before Open, and the leg attacks need an honest pair that passes at
  current pool prices, which there was not at the time. The report is
  [deployments/red-team-preprod.json](deployments/red-team-preprod.json).
  An earlier rehearsal deployment, on a script without the share floor, did
  not refuse `withdraw-to-one-share`; [docs/preprod.md](docs/preprod.md#earlier-deployments)
  explains it.

The preprod attacks were evaluated and not submitted. The report records that
the vault's spend failed; it does not identify which rule failed (see the
limitations page).

## The frontend

The frontend (`frontend/`, Vite and React; live at
<https://handoff-protocol.vercel.app>) reads the deployed vault from
preprod through Koios, with no key needed, and switches to Blockfrost by
itself if Koios's free limit runs out and a Blockfrost key is configured. Its first screen shows the live vault and a
replay of the agent's preprod run. Other pages set out what the agent cannot do, let a visitor try
to break the vault, and link each claim to its proof on chain.

A deposit needs tUSD as well as ADA, in the vault's current ratio. tUSD is
this deployment's test token and only the team can mint it, so to try a
deposit on preprod, open an issue on this repository to ask for some.

## Running it

Requirements: [just](https://just.systems), [Aiken](https://aiken-lang.org)
1.1.24, and Node.js with npm. The devnet suite needs
[Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`);
without it, `just test` skips the devnet suite and still passes.

```bash
just build            # Aiken blueprint, off-chain library, frontend
just test             # Aiken tests, off-chain tests, frontend tests, devnet suite
just frontend         # frontend dev server against preprod
just deploy-preprod   # deploy a vault to preprod (resumable; --fresh starts over)
just agent-preprod    # one agent tick against deployments/preprod.json
```

`just agent-preprod 1 --dry-run` reads the deployed vault, decides and logs
the decision without a wallet. A live tick must be signed by the agent key
named in Settings.

**Providers.**

- *Frontend.* The page reads from Koios and needs no key; it offers no
  provider choice. When Koios's free limit is used up, or Koios fails, it
  switches to Blockfrost automatically if `frontend/.env` sets
  `BLOCKFROST_KEY` (a preprod project id; `BLOCKFROST_URL` optionally names
  another Blockfrost-style endpoint, such as Demeter). The key stays on the
  dev or preview server, whose `/blockfrost` proxy adds it to each request;
  it is never put in the browser bundle. A small "Data:" label in the corner
  shows which source is in use.
- *Off-chain (deploy, agent, red team).* Set `DEMETER_BLOCKFROST_URL` and
  `DEMETER_BLOCKFROST_KEY` in `off-chain/.env` to use Demeter's
  Blockfrost-compatible API; with them blank the scripts use public Koios.
  The wallet is named by `AGENT_MNEMONIC_ENV` (the variable that holds the
  mnemonic) and, optionally, `AGENT_ENV_FILE`. The variables are listed in
  `off-chain/.env.example`. Use a test wallet only.

`just deploy-preprod --fresh` deploys a new Settings instance and vault from
your wallet. Its first deposit is 1,000 ADA plus tUSD in the Minswap pool's
ratio, so the wallet needs preprod tUSD. The tUSD minting policy is a
single-signature native script held by the team.

## Deployed on preprod

From [deployments/preprod.json](deployments/preprod.json), deployed on
11 December 2026:

| Item | Value |
|---|---|
| Vault address | `addr_test1wz4za0tv87aw7nkgxsgpdmnvhnht9mlxzs63sxkap0sfggqhcp9sn` |
| Vault script hash and token policy | `aa2ebd6c3fbaef4ec8341016ee6cbceeb2efe61435181add0be09420` |
| Vault stake address | `stake_test17z4za0tv87aw7nkgxsgpdmnvhnht9mlxzs63sxkap0sfggqhsla8e` |
| Order book address | `addr_test1wpyfl5ax2swq7qddyrvrhkfphmx3f6g5xzphzrwm9n0udrqqyplzj` |
| Settings address | `addr_test1wzklnsdvs32pyuz7rxu7ztqnx3kr0j5ufdmeny2zl94zfmgrv07c0` |
| Settings policy | `adf9c1ac845412705e19b9e12c13346c37ca9c4b77999142f96a24ed` |
| tUSD | policy `2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b0`, name `tUSD` |

A test in `off-chain/src/vault.test.ts` rebuilds the vault and order-book
scripts from the recorded parameters and the current blueprint, and checks
that their hashes and addresses equal the ones above.
[docs/preprod.md](docs/preprod.md) gives the venue addresses, the Settings
values and every transaction.

## Repository layout

| Path | Contents |
|---|---|
| `on-chain/` | Aiken: `validators/vault.ak`, `validators/order_book.ak`, `lib/handoff/` (rules, venue adapters, types) |
| `off-chain/` | TypeScript and Mesh: transaction builders, the agent (`src/agent/`), deploy, simulator and red-team scripts |
| `frontend/` | Vite and React web app |
| `devnet/` | Yaci DevKit devnet and the integration test runner |
| `spec/` | The protocol specification and the design log |
| `deployments/` | Preprod deployment and red-team reports |
| `docs/` | [Decisions and limitations](docs/decisions-and-limitations.md), [preprod deployment](docs/preprod.md) |

The scaffold's gift-card example (`on-chain/validators/giftcard.ak`) is still
in the repository; it is not part of the vault.

## Limitations

The vault bounds what the agent can do; it does not make the agent trade
well. A window can still lose money, and the window that crosses the loss
budget books its whole loss before trading stops. Spot prices from a
shallow pool can be pushed, and several liveness issues remain. The vault
has no funding phase yet: the product will open each vault with one, in which
it takes deposits but no trades until it reaches a target size, so that no
depositor holds most of a small pool and trades are large enough to cover
their fees. These, the
design decisions behind them and the path to mainnet are set out in
[docs/decisions-and-limitations.md](docs/decisions-and-limitations.md).

## Credits

This project builds on the following work.

- **cardano-init** (Input Output): the project scaffold, its Justfiles, the
  `.env` wiring between components and the gift-card example.
- **contracts-library-aiken** and **@contracts-library/meshjs** (Input
  Output, pre-release and not audited): the Settings validator
  (`settings_typed`, used as-is), and the vault's use of `DataCheck`,
  `payout_datums_valid` and `only_allowed_assets_moved`. The order book's
  design follows the library's exploration of order-book swaps, which is
  modelled on cardano-swaps (Apache-2.0); our validator is written from
  scratch.
- **Aiken** and its standard library, for the validators.
- **Mesh** (`@meshsdk/core`), for transaction building and providers.
- **Yaci DevKit**, for the local devnet.
- **Minswap V2**: its compiled blueprint is vendored unchanged in
  `off-chain/vendor/minswap-v2/` (GPL-3.0, with its licence and source
  commit) to deploy a private copy on the devnet. All credit for those
  contracts goes to Minswap Labs.
- **SundaeSwap**: the vault places orders at the SundaeSwap v4 order
  contract on preprod and reads its pool.
- **Koios**, the default keyless provider, and **Demeter**, the provider we
  used for the preprod deployment.
- **React** (MIT), for the frontend, and **Vite** (MIT), with
  `@vitejs/plugin-react` and `vite-plugin-node-polyfills` (MIT), to build it.
- **@noble/hashes** (MIT), for SHA3 hashing in the off-chain library, and
  **dotenv** (BSD-2-Clause), for reading `.env` files.
- **TypeScript** (Apache-2.0), **tsx** (MIT) and **Vitest** (MIT), for the
  TypeScript code, its scripts and its tests.
- **Fonts**: Barlow and IBM Plex Mono, through `@fontsource`.
- **motion**, for frontend animation. Some frontend visual patterns are
  adapted from Magic UI (MIT); the source comments say where.
