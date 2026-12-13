# Handoff Protocol: guarded arbitrage vault

This document specifies the vault. The validators in `on-chain/validators/`
enforce the rules below.

## Overview

Depositors pool ADA and one test token (`tUSD`) in a **vault**. An **agent** (a
bot, an LLM or a person) trades the pool in two ways and never holds the
pool's money. Its authority is written into the vault validator and into a
governed Settings UTxO, so anyone can check what it may and may not do.

- **Feature 1, arbitrage on order books.** The agent takes two crossing
  outside orders on [`order_book`](order-book.md) in one transaction. The
  vault checks only the result: no less of either asset, and a minimum profit.
  The agent's wallet pays the transaction fee.
- **Feature 2, paired limit orders on batcher DEXes.** The agent opens a
  window: two limit orders (legs) at approved Minswap V2 or SundaeSwap order
  addresses. If every leg fills at its own limit the pool loses nothing, and
  every limit lies close to what the venue's pool pays for that size. The
  orders come back as fills or refunds, are merged into the vault, and the
  books close with the window's result counted against a loss budget.

Depositors deposit and withdraw **in kind**, in the vault's current ratio,
like liquidity shares on a DEX. There is no outside price oracle: prices are
read from the venues' own pool UTxOs, given as reference inputs.

| Guardrail | Where it is enforced |
|---|---|
| F1 ends with no less of either asset and a minimum profit | `Arbitrage` |
| Value leaves the vault only into legs at approved venue credentials | `Open` |
| Every leg datum passes its venue's `DataCheck` and the vault's adapter (vault as canceller and receiver) | `Open`, via the library's `payout_datums_valid` and `dex.ak` |
| If all legs fill at their limits the pool loses nothing | `Open`, paired-limit rule |
| Each limit lies within a band around the pool's output for the leg's size | `Open`, pool reference input |
| Value in legs is capped, and so is each batcher fee; at most `max_legs_per_window` legs; no cancel tip | `Open` |
| A window is valued at the lowest result over the price at `Open` and every venue's pool price at the close | closing the books |
| Only allowed assets move | `Open`, via the library's `only_allowed_assets_moved` |
| Every leg expires by the window end; anyone may cancel after it | `Open`, `Cancel` |
| A loss budget per period; exceeding it halts trading to the period's end | closing the books |
| A withdrawal window after every close | closing the books |
| A window lasts at most `max_window_ms` from `Open`'s lower bound | `Open` |
| No deposits, withdrawals or fee charges while legs are out | `pending` |
| Every deposit brings at least `min_deposit_lovelace` | `Deposit` |
| Shares outstanding are 0 or at least 1 000 000 | `Deposit`, `Withdraw` |
| Settings change only by Propose, then Apply after a configured delay (0 on the preprod demo) | the library's `settings_typed` validator, used as-is |

## Actors

| Actor | Role |
|---|---|
| Operator | Launches the vault and owns the Settings instance (propose, apply). |
| Agent | The key named in Settings. Signs `Arbitrage` and `Open`, and may `Cancel` at any time. |
| Depositor | Deposits ADA and tUSD for shares; burns shares to withdraw. |
| Outside trader | Posts the order-book orders that feature 1 takes. |
| Batcher | Executes a DEX order, or kills it where the order allows. |
| Anyone | May merge returns and strays, cancel after the window end, and charge fees. |
| Fee recipient | Address in Settings that receives the management fee, as shares. |

## Assets

All vault tokens share one policy: the hash of the `vault` multivalidator.

- **Thread NFT** (name `vault`): exactly one exists. It marks the state UTxO,
  which holds the pool.
- **Shares** (name `HPS`): fungible claims on the pool.
- **ORD markers** (name `ORD`): fungible, one inside every leg. The number
  outstanding is the number of legs still out (`pending`). Books are counted,
  not matched order by order.

## Settings (`VaultSettings`)

Stored in the `current` field of a ContractsLibrary Settings UTxO, wrapped in a
single-field record (`VaultSettingsDatum { settings }`) because
`settings_typed` accepts only `Constr(0, [_])`.

| Field | Meaning |
|---|---|
| `paused` | No `Arbitrage`, `Open` or `Deposit`. `Withdraw`, `Merge`, `Cancel` and `ChargeFees` stay open. |
| `agent` | Verification-key hash that signs `Arbitrage` and `Open`, and may `Cancel` before the window end. |
| `venues` | `Pairs<Credential, Venue>`: approved order credentials, in order. `Venue` is `MinswapV2 { rule, lp_asset }` (the ADA/tUSD pool the order must name; its pool UTxO holds the `MSP` token under `lp_asset`'s policy) or `Sundae { rule, swap_module, other_constraints, pool_nft, price_num, price_den, fee_bps }` (the swap module, the exact list of other constraint modules, the pool's identifying token, and the pool's constant-sum curve: `price_num / price_den` tUSD per lovelace and its fee, which to our knowledge a SundaeSwap v4 pool does not keep in its datum). `rule` is a library `DataCheck` on the order datum. |
| `allowed_assets` | `Pairs<PolicyId, List<AssetName>>` that may move, library semantics. |
| `min_profit_lovelace`, `min_profit_token` | Smallest gain an arbitrage or a window must lock in, in either asset. |
| `max_leg_lovelace`, `max_leg_token` | Most lovelace and most tUSD that the legs of one window may hold in total. |
| `max_batcher_fee` | Most lovelace one leg may pay out as batcher fee. |
| `max_price_deviation_bps` | Width of the band around the pool's output, in basis points (300 = 3 %). |
| `max_legs_per_window` | Most legs one `Open` may place (2). |
| `max_window_ms` | Longest a window may last from `Open`'s lower bound. |
| `withdraw_window_ms` | After the books close, how long before the next `Open`. |
| `period_ms`, `max_loss_per_period` | Loss budget in lovelace per fixed `[start, end)` period. |
| `deposit_cap` | Most lovelace the vault may hold after a deposit. |
| `min_deposit_lovelace` | Least lovelace one deposit must bring (1 000 ADA). |
| `mgmt_fee_bps` | Yearly management fee, in basis points. |
| `fee_recipient` | Address that receives fee shares. |

The vault refuses Settings with `period_ms <= 0`, `max_loss_per_period < 0`,
`max_price_deviation_bps > 1000`, `max_legs_per_window < 2`, or a SundaeSwap
venue whose `price_num` or `price_den` is not positive. A `Cancel` that does
not close the books reads Settings without these checks, so every leg but the
one whose return closes the books can still come home while bad Settings wait
for a repair.

## Validator: `vault` (multivalidator: mint, spend, withdraw)

Parameters: `settings_policy`, `settings_name` (the Settings instance),
`token_policy`, `token_name` (the pool's second asset, tUSD) and
`seed: OutputReference` (spent once to mint the thread NFT).

### State datum

```
VaultState {
  shares: Int,                 -- shares outstanding
  pending: Int,                -- ORD outstanding; 0 = books closed
  window: Option<Window>,      -- set by Open, cleared when the books close
  period_end: Int,             -- end of the current loss period; 0 = none yet
  period_loss: Int,            -- lovelace lost in that period
  halted_until: Int,           -- no Open or Arbitrage before this POSIX ms time
  trade_after: Int,            -- no Open before this POSIX ms time
  last_fee_time: Int,          -- POSIX ms of the last fee charge
}

Window {
  start_lovelace: Int, start_token: Int,   -- state balances before Open
  price_num: Int, price_den: Int,          -- pool price at Open, tUSD per lovelace
  window_end: Int,
}
```

### Redeemers

Spend (state UTxO): `Deposit`, `Withdraw`, `Arbitrage`, `Open`, `Cancel`,
`Merge`, `ChargeFees`.

Every action requires exactly one output carrying the thread NFT (one unit),
at the state input's address, with an inline `VaultState`, no reference
script, and a value of only ADA, tUSD and the thread NFT. The value
restriction stops anyone bloating the state with junk tokens until it no
longer fits in a transaction.

A vault UTxO **without** the thread NFT (a return or a stray) may be spent
only in a transaction that spends the state UTxO under `Merge` or `Cancel`.

Mint: `Init` and `ByState`.

- `Init` spends `seed`, mints exactly one thread NFT and nothing else of the
  vault's policy, and places it in a state output at the vault's script
  address (no stake credential) with a clean value, no reference script and a
  fresh state: `shares = 0`, `pending = 0`, `window = None`, `period_end = 0`,
  `period_loss = 0`, `halted_until = 0`, `trade_after = 0`. `last_fee_time`
  lies within the transaction's validity range.
- `ByState` requires the state UTxO to be spent. The spend logic fixes the
  exact own-policy mint of each action:

| Action | Own-policy mint |
|---|---|
| `Deposit` | `+m` HPS |
| `Withdraw` | `-b` HPS |
| `Arbitrage` | nothing |
| `Open` | `+n` ORD, one per leg |
| `Merge`, `Cancel` | `-k` ORD, one per ORD spent (nothing if `k = 0`) |
| `ChargeFees` | `+f` HPS, `f > 0` |

Withdraw purpose: the vault's stake credential. A SundaeSwap leg names the
vault script as its owner, so cancelling it needs a withdrawal from that
credential. The withdrawal passes only if the state UTxO is spent in the same
transaction, under any redeemer; the state's own rules then decide.

### Rules

Let `S` be `shares`; `A`, `U` the state input's lovelace and tUSD; `A'`, `U'`
those of the state output; `t0`, `t1` the validity bounds.

**Marker hygiene.** An input carrying ORD at the vault address (a return) may
be spent only under `Merge` or `Cancel`. An input carrying ORD elsewhere (a
live leg) may be spent only under `Cancel`. `Deposit`, `Withdraw`,
`Arbitrage`, `Open` and `ChargeFees` refuse any input carrying ORD.

**Deposit** (not paused; `pending = 0`). The depositor adds lovelace
`dA >= min_deposit_lovelace` and tUSD `dU`, and `m > 0` HPS are minted, with:
- `S = 0`: `m = dA` and `m >= 1 000 000`, one share per lovelace, so the
  first depositor cannot set a coarse share price that later deposits round
  down to;
- `S > 0`: `m * A <= dA * S`, and if `U > 0`, `m * U <= dU * S`.

Rounding favours the vault. The state value does not fall, `A' <= deposit_cap`,
and the datum changes only in `shares`.

**Withdraw** (`pending = 0`; allowed while paused). Burning `b` HPS with
`0 < b <= S` lets the state value fall by at most `floor(b * A / S)` lovelace
and `floor(b * U / S)` tUSD. `S - b` is 0 or at least 1 000 000, so a sole
holder cannot shrink the supply to a few shares and then raise their price
with a donation merged into the state. The datum changes only in `shares`.

**Arbitrage** (agent signs; not paused; `t0 >= halted_until`). `A' >= A`,
`U' >= U`, and `A' - A >= min_profit_lovelace` or `U' - U >= min_profit_token`.
The datum is unchanged and nothing of the vault's policy is minted. It is
allowed while `pending > 0`: it cannot lose, and it does not touch the
window's opening balances. The outside orders are filled through
`order_book`'s own `Fill` rule; the vault does not look at them.

**Open** (agent signs; not paused; `pending = 0`; `t0 >= trade_after`;
`t0 >= halted_until`; both bounds finite and `t1 - t0 <= 15 minutes`). A leg
is an output at an approved venue credential.
1. Every output not at the vault's own credential that goes to a venue
   credential carries an inline datum satisfying that venue's `DataCheck`
   (library `payout_datums_valid`).
2. Each leg holds exactly one ORD, only ADA, tUSD and that ORD, and no
   reference script. At least two legs and at most `max_legs_per_window`; `n`
   is their number, and `+n` ORD is minted.
3. For each leg the adapter in `dex.ak` reads the offer (an asset and an
   amount, both positive), the minimum receive (positive), a fee and an expiry.
   The offered and received assets must be ADA and tUSD, one each way. The leg
   holds at least its offered lovelace plus its fee, and at least its offered
   tUSD. Its fee is at most `max_batcher_fee`. Any expiry is at most
   `window_end`.
4. Price band. Each leg's venue pool is among the reference inputs (see
   "Venue adapters"). With `expected` the pool's output for the leg's offer
   (after the pool's fee), `expected > 0` and
   `expected * (10000 - bps) <= limit * 10000 <= expected * (10000 + bps)`,
   where `limit` is the leg's minimum receive and `bps` is
   `max_price_deviation_bps`. A limit far from the market, on either side, is
   refused. The pool of every venue in `venues` is also referenced, legs or
   not, so a window cannot open under Settings whose close could not be priced.
5. Paired-limit rule. Over all legs, per asset, `net = receive - offer` (the
   fee is deducted from lovelace). Both nets are `>= 0`, and one is at least
   its minimum profit.
6. The legs together hold at most `max_leg_lovelace` lovelace and
   `max_leg_token` tUSD, and the state output falls by exactly that:
   `A' + held_lovelace = A` and `U' + held_token = U`.
7. `window_end <= t0 + max_window_ms`.
8. Only allowed assets move at the vault (library `only_allowed_assets_moved`).
9. The new state sets `pending = n` and `window` to the opening balances `A`,
   `U`, the first leg's pool price and `window_end`; its other fields are
   unchanged.

**Cancel** (the agent signs, or `t0 > window_end`). Every spent vault UTxO
and every spent live leg goes into the state output, less the ORD burned. The
state value holds at least their sum. `pending` falls by the ORD spent. At
least one return, stray or live leg must be spent besides the state.

**Merge** (anyone). As `Cancel`, except that no live leg may be spent: only
vault UTxOs, that is, returns and strays, and at least one of them.

Both: nothing but ORD of the vault's policy is minted, and exactly the ORD
spent are burned. `pending` stays at or above zero.

**Closing the books.** When `Merge` or `Cancel` takes `pending` from above
zero to zero, the same transaction closes the books. The validity range is at
most 15 minutes. The pool of every venue in `venues` must be among the
reference inputs, so the closer cannot choose which pool sets the price. With
`(A0, U0)` the window's opening balances, and for a price `(p_num, p_den)`:
- `r(p) = floor(((A' - A0) * p_num + (U' - U0) * p_den) / p_num)`, a value in
  lovelace. Batcher fees paid by the legs left the vault, so they are part of
  the loss.
- `result` is the minimum of `r(price at Open)` and `r(p)` for each venue's
  pool price `p` at the close. A price pushed just before `Open` or just
  before the close limits what can be hidden, but pushing the pool both
  before `Open` and before the close can still hide part of a loss.
- A negative result is a loss. It is charged to the period containing `t1`
  (`[start, end)`): a later period replaces the stored one, an earlier or
  equal one adds to it. If the period's loss exceeds `max_loss_per_period`,
  `halted_until` becomes the period's end.
- `trade_after = t1 + withdraw_window_ms`, so depositors get a window to
  leave. The length limit stops a stranger pushing it far ahead.
- `pending = 0` and `window = None`.

If `pending` stays above zero, only `pending` changes.

**ChargeFees** (`pending = 0`; anyone; `S > 0`; `t0 >= last_fee_time`).
Mints `f > 0` HPS to an output at `fee_recipient` and sets
`last_fee_time = t0`. A charge of zero shares is refused, so nobody can move
`last_fee_time` forward for free and erase the fee through rounding. The
state value does not fall.

### Fees

There is one fee, the management fee:
`f = floor(S * mgmt_fee_bps * (t0 - last_fee_time) / (10000 * YEAR_MS))`.
There is no performance fee.

## Venue adapters

`dex.ak` reads each venue's order datum and its pool.

**Minswap V2 order**: a `SwapExactIn` with a specific amount, a minimum
receive and an expiry with a cancel tip of 0; the canceller is the vault
script; both receivers are exactly the vault's script address; `lp_asset` is
the venue's pool. The fee is the order's `max_batcher_fee`.

**Minswap V2 pool**: the reference input holding one `MSP` token under
`lp_asset`'s policy, whose inline pool datum names ADA and tUSD. Its output
for `x` in is the constant-product amount after the pool's fee for that
direction: `(10000 - fee) * x * R_out / (10000 * R_in + (10000 - fee) * x)`.
Its price is `R_tUSD / R_lovelace`.

**SundaeSwap order** (the "v4" layout observed on preprod): the owner is the
vault script; the destination is the vault's script address; the first
constraint is the venue's swap module with a swap of one offered and one
received asset; the remaining constraints are exactly the venue's
`other_constraints`. The fee is the larger of the budget and the maximum per
execution. The datum has no expiry, so the window is enforced through
`Cancel`. The owner is a script, so a cancel also withdraws 0 from the
vault's stake credential (the withdraw purpose above).

**SundaeSwap pool**: the reference input holding the venue's `pool_nft`; its
datum's first field gives the reserves. The curve is constant sum at the
venue's `price_num / price_den` with `fee_bps`: `x` lovelace in gives
`x * price_num * (10000 - fee_bps) / (price_den * 10000)` tUSD, and the other
way round; the output is capped at the pool's reserve. Its price is
`price_num / price_den`.

## Venues

- Feature 1 trades on [`order_book`](order-book.md), which is not listed in
  `venues`; the vault only checks the result.
- Feature 2 legs go to the approved Minswap V2 and SundaeSwap order
  credentials in `venues`, priced against the venues' pools.

## Invariants

1. Exactly one thread NFT exists; the state UTxO is the only UTxO that holds it.
2. Shares are minted only against deposits (pro rata, rounded down) or as fees
   computed from Settings rates. Shares outstanding are 0 or at least
   1 000 000.
3. An arbitrage leaves the pool with no less of either asset.
4. Pool value leaves the state only into legs at approved venues, whose
   receivers and canceller are the vault; at most the exposure caps are out at
   once; each limit is within the band of its pool's output; if every leg
   fills at its limits the pool loses nothing.
5. `pending` equals the ORD outstanding. Deposits, withdrawals and fee charges
   happen only when it is zero.
6. Every window ends by `window_end`, at most `max_window_ms` after `Open`'s
   lower bound; after it anyone can cancel and merge, and every close is
   followed by a withdrawal window.
7. A window's result is the lowest of its value at the price recorded at
   `Open` and at each venue's pool price at the close. Losses per period
   beyond the budget halt `Open` and `Arbitrage` to the period's end.

## Threat model

| Threat | Defence |
|---|---|
| Agent key leaked; attacker pays itself | `Arbitrage` must end with no less of either asset; `Open` sends value only to legs whose receivers are the vault; the agent's wallet pays the fee. |
| Leg that pays proceeds to the attacker | Venue `DataCheck` and adapter pin canceller and receivers to the vault. |
| Leg for an unlisted asset or pool | `only_allowed_assets_moved`; the adapters accept only ADA and tUSD, in the venue's pool or swap module. |
| One window drains the pool | `max_leg_lovelace` and `max_leg_token`. |
| Fill at a loss | Paired-limit rule; the window's result is charged to the period budget, and exceeding it halts trading. |
| Legs priced far from the market (a gift to the batcher, or legs that never fill) | Price band against the venue's pool. |
| Price pushed before `Open` to understate a loss | The close takes the lowest result over the `Open` price and every venue's close price. This limits a push; it does not prevent one made both before `Open` and before the close. |
| Closer picks the pool that values the window best | Every venue's pool must be referenced at the close. |
| Window stretched by a long validity range | `Open` valid for at most 15 minutes; `window_end` counted from its lower bound. |
| Many legs, each paying a fee or a tip | At most `max_legs_per_window` legs; cancel tip 0. |
| First depositor inflates the share price with dust, or mints few shares for a large deposit | `min_deposit_lovelace`; the first deposit mints one share per lovelace; shares outstanding stay 0 or at least 1 000 000. This limits, not prevents, a coarse price: a deposit still rounds down by up to one share, and a sole holder can raise the share price by a donation, but a price of `P` per share needs at least `10^6 * P` in the vault. |
| A `Merge` that brings nothing back, to occupy the state UTxO | `Merge` and `Cancel` must spend at least one other input. |
| Orders held for ever, blocking withdrawals | Every leg expires by `window_end`; anyone cancels and merges after it; a withdrawal window follows every close. |
| Trade while the operator has paused | `paused` checked on `Open`, `Arbitrage` and `Deposit`. |
| Junk tokens sent into the state UTxO | State value restricted to ADA, tUSD and the thread NFT; legs to ADA, tUSD and ORD. |
| Fee clock reset by zero-fee charges | Zero charges refused. |
| Drain a leg or return through another action | Marker hygiene. |
| A stranger stretches the close to push `trade_after` far ahead | Closing transactions are valid for at most 15 minutes. |
| Settings changed abruptly | Library Propose/Apply; the pending value is public, and Apply comes after a configured delay (0 on the preprod demo) that sets how long depositors have to react. |

## Limits

Known limits of the design.

- One ORD that never returns blocks withdrawals; there is no write-off.
- The band uses the pool's state at `Open`; the pool can still move before the
  batcher executes, so a leg may not fill.
- A sole holder can still raise the share price by donating to the vault and
  merging it; with at least 1 000 000 shares outstanding, making one share
  worth 1 000 ADA takes about 10^9 ADA in the vault.
- A first deposit or a merged stray can leave the vault holding one tUSD unit.
  The tUSD bound then moves in steps of `S / U` shares, so a client that
  rounds `dU` down gets far fewer shares, and every later depositor must
  bring tUSD.
- Prices are pool spot prices. An agent who pushes a shallow pool both before
  `Open` and before its own close can hide part of a window's loss, at the
  cost of the pool fees on two round trips.
- A venue's pool that stops existing, or a venue added by Settings while a
  window is open, blocks the close until Settings are repaired. Skipping a
  missing pool would hand the closer back the choice of pools, since on
  chain a missing pool and an unreferenced one look the same.
- The close reads `venues` from the Settings current at the close, so an
  Apply in the middle of a window changes which pools value it. This needs
  a governed Settings change; storing the pool set in `Window` at `Open`
  would remove it.
- A pool is found by its NFT, not its address. This is safe while only the
  venue's factory mints that NFT and the pool script keeps it, as to our
  knowledge holds for Minswap V2 and SundaeSwap.
- Settings checks do not cover `venues = []` (the close then uses `Open`'s
  price alone), a negative `withdraw_window_ms`, a SundaeSwap `fee_bps` above
  10 000 (every `Open` fails) or `min_deposit_lovelace`. All need a
  governed Settings change. The `Cancel` or `Merge` that closes the books
  still needs valid Settings, so under bad Settings the last leg and every
  withdrawal wait for the repair.
- The red-team run counts a vault script failure as the attack refused; it
  does not check which rule failed, and a few attacks change more than one
  thing.
- A SundaeSwap venue's price is the Settings constant, not the pool's state.
  A constant far from the market makes closes conservative (more loss), not
  lenient, since the lowest result counts.
- After `window_end` anyone may close, so a stranger who pushes a pool for one
  block can book a spurious loss and halt trading to the period's end. No
  funds are lost; the agent avoids it by closing first.
- Anyone can occupy the state UTxO by merging a stray of about 1 ADA per
  block, which can delay withdrawals; each such spend donates the stray to
  the vault. A withdrawal queue is the structural fix.
- A leg's own address is the venue's payment credential with any stake
  credential, so the agent may delegate a leg's ADA while it is out; with
  windows of minutes the rewards are negligible.
- `Init` bounds `last_fee_time` by its validity range but not that range's
  width, so the operator can start the fee clock in the past. The withdraw
  purpose passes under any state redeemer, not only `Cancel`. A window may be
  opened with `window_end` already passed, which only makes its legs
  cancellable at once.
- The agent can still trade at bad prices within its limits. The guardrails
  bound the damage and stop theft; they do not guarantee profit.
