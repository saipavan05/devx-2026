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
  window: two or more limit orders (legs) at approved Minswap V2 or SundaeSwap
  order addresses. If every leg fills at its own limit the pool loses nothing.
  The orders come back as fills or refunds, are merged into the vault, and the
  books close with the window's result counted against a loss budget.

Depositors deposit and withdraw **in kind**, in the vault's current ratio,
like liquidity shares on a DEX. There is no price oracle.

| Guardrail | Where it is enforced |
|---|---|
| F1 ends with no less of either asset and a minimum profit | `Arbitrage` |
| Value leaves the vault only into legs at approved venue credentials | `Open` |
| Every leg datum passes its venue's `DataCheck` and the vault's adapter (vault as canceller and receiver) | `Open`, via the library's `payout_datums_valid` and `dex.ak` |
| If all legs fill at their limits the pool loses nothing | `Open`, paired-limit rule |
| Value in legs is capped, and so is each batcher fee | `Open` |
| Only allowed assets move | `Open`, via the library's `only_allowed_assets_moved` |
| Every leg expires by the window end; anyone may cancel after it | `Open`, `Cancel` |
| A loss budget per period; exceeding it halts trading to the period's end | closing the books |
| A withdrawal window after every close | closing the books |
| No deposits, withdrawals or fee charges while legs are out | `pending` |
| Settings change only by Propose then a timelocked Apply | the library's `settings_typed` validator, used as-is |

## Actors

| Actor | Role |
|---|---|
| Operator | Launches the vault and owns the Settings instance (propose, apply). |
| Agent | The key named in Settings. Signs `Arbitrage` and `Open`, and may `Cancel` at any time. |
| Depositor | Deposits ADA and tUSD for shares; burns shares to withdraw. |
| Outside trader | Posts the order-book orders that feature 1 takes. |
| Batcher | Executes a DEX order, or kills it where the order allows. |
| Anyone | May merge returns and strays, cancel after the window end, and charge fees. |
| Fee recipient | Address in Settings that receives fee shares. |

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
| `venues` | `Pairs<Credential, Venue>`: approved order credentials. `Venue` is `MinswapV2 { rule, lp_asset }` (the ADA/tUSD pool the order must name) or `Sundae { rule, swap_module, other_constraints }` (the swap module and the exact list of other constraint modules). `rule` is a library `DataCheck` on the order datum. |
| `allowed_assets` | `Pairs<PolicyId, List<AssetName>>` that may move, library semantics. |
| `min_profit_lovelace`, `min_profit_token` | Smallest gain an arbitrage or a window must lock in, in either asset. |
| `max_leg_lovelace`, `max_leg_token` | Most lovelace and most tUSD that the legs of one window may hold in total. |
| `max_batcher_fee` | Most lovelace one leg may be able to pay out as batcher fee or cancel tip. |
| `max_window_ms` | Longest a window may stay open past `Open`'s upper bound. |
| `withdraw_window_ms` | After the books close, how long before the next `Open`. |
| `period_ms`, `max_loss_per_period` | Loss budget in lovelace per fixed `[start, end)` period. |
| `deposit_cap` | Most lovelace the vault may hold after a deposit. |
| `mgmt_fee_bps`, `perf_fee_bps` | Yearly management fee and performance fee, in basis points. |
| `fee_recipient` | Address that receives fee shares. |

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
  hwm: Int,                    -- high-water mark of growth per share
  last_fee_time: Int,          -- POSIX ms of the last fee charge
}

Window {
  start_lovelace: Int, start_token: Int,   -- state balances before Open
  price_num: Int, price_den: Int,          -- reference price, tUSD per lovelace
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
  vault's policy, and places it in a state output with a clean value, no
  reference script and a fresh state: `shares = 0`, `pending = 0`,
  `window = None`, `period_end = 0`, `period_loss = 0`, `halted_until = 0`,
  `trade_after = 0`, `hwm = 0`. `last_fee_time` may be any time at or after 0.
- `ByState` requires the state UTxO to be spent. The spend logic fixes the
  exact own-policy mint of each action:

| Action | Own-policy mint |
|---|---|
| `Deposit` | `+m` HPS |
| `Withdraw` | `-b` HPS |
| `Arbitrage` | nothing |
| `Open` | `+n` ORD, one per leg |
| `Merge`, `Cancel` | `-k` ORD, one per ORD spent (nothing if `k = 0`) |
| `ChargeFees` | `+f` HPS (nothing if `f = 0`) |

Withdraw purpose: the vault's stake credential. A SundaeSwap leg names the
vault script as its owner, so cancelling it needs a withdrawal from that
credential. The withdrawal passes only if the state UTxO is spent in the same
transaction; the state's `Cancel` rules then decide.

### Rules

Let `S` be `shares`; `A`, `U` the state input's lovelace and tUSD; `A'`, `U'`
those of the state output; `t0`, `t1` the validity bounds.

**Marker hygiene.** An input carrying ORD at the vault address (a return) may
be spent only under `Merge` or `Cancel`. An input carrying ORD elsewhere (a
live leg) may be spent only under `Cancel`. `Deposit`, `Withdraw`,
`Arbitrage`, `Open` and `ChargeFees` refuse any input carrying ORD.

**Deposit** (not paused; `pending = 0`). The depositor adds lovelace `dA` and
tUSD `dU`, and `m > 0` HPS are minted, with:
- `S = 0`: `m <= dA`;
- `S > 0`: `m * A <= dA * S`, and if `U > 0`, `m * U <= dU * S`.

Rounding favours the vault. The state value does not fall, `A' <= deposit_cap`,
and the datum changes only in `shares`.

**Withdraw** (`pending = 0`; allowed while paused). Burning `b` HPS with
`0 < b <= S` lets the state value fall by at most `floor(b * A / S)` lovelace
and `floor(b * U / S)` tUSD. The datum changes only in `shares`.

**Arbitrage** (agent signs; not paused; `t0 >= halted_until`). `A' >= A`,
`U' >= U`, and `A' - A >= min_profit_lovelace` or `U' - U >= min_profit_token`.
The datum is unchanged and nothing of the vault's policy is minted. It is
allowed while `pending > 0`: it cannot lose, and it does not touch the
window's opening balances. The outside orders are filled through
`order_book`'s own `Fill` rule; the vault does not look at them.

**Open** (agent signs; not paused; `pending = 0`; `t0 >= trade_after`;
`t0 >= halted_until`; both bounds finite). A leg is an output at an approved
venue credential.
1. Every output not at the vault's own credential that goes to a venue
   credential carries an inline datum satisfying that venue's `DataCheck`
   (library `payout_datums_valid`).
2. Each leg holds exactly one ORD, only ADA, tUSD and that ORD, and no
   reference script. At least two legs; `n` is their number, and `+n` ORD is
   minted.
3. For each leg the adapter in `dex.ak` reads the offer (an asset and an
   amount, both positive), the minimum receive (positive), a fee and an expiry.
   The offered and received assets must be ADA and tUSD, one each way. The leg
   holds at least its offered lovelace plus its fee, and at least its offered
   tUSD. Its fee is at most `max_batcher_fee`. Any expiry is at most
   `window_end`. A Minswap leg must carry an expiry.
4. Paired-limit rule. Over all legs, per asset, `net = receive - offer` (the
   fee is deducted from lovelace). Both nets are `>= 0`, and one is at least
   its minimum profit.
5. The legs together hold at most `max_leg_lovelace` lovelace and
   `max_leg_token` tUSD, and the state output falls by exactly that:
   `A' + held_lovelace = A` and `U' + held_token = U`.
6. `window_end <= t1 + max_window_ms`.
7. Only allowed assets move at the vault (library `only_allowed_assets_moved`).
8. The new state sets `pending = n` and `window` to the opening balances `A`,
   `U`, the reference price and `window_end`; its other fields are unchanged.
   The reference price is the mediant of the legs' limit prices: tUSD offered
   plus tUSD received, over lovelace offered plus lovelace received.

The adapters. **Minswap V2**: a `SwapExactIn` with a specific amount, a
minimum receive, an expiry and a cancel tip; the canceller is the vault
script, both receivers are at the vault's script credential, and `lp_asset` is
the venue's pool. The fee is the larger of the order's own batcher fee and the tip.
**SundaeSwap** (the "v4" order layout observed on preprod): the owner is the
vault script, the destination is at the vault's script credential, the first
constraint is the venue's swap module with a swap of one offered and one
received asset, and the remaining constraints are exactly the venue's
`other_constraints`. The fee is the larger of the budget and the maximum per
execution. The datum has no expiry, so the window is enforced through
`Cancel`.

**Cancel** (the agent signs, or `t0 > window_end`). The state input, every
other spent vault UTxO and every spent live leg go into the state output, less
the ORD burned. The state value holds at least their sum. `pending` falls by
the ORD spent.

**Merge** (anyone). As `Cancel`, except that no live leg may be spent: only
vault UTxOs, that is, the state input, returns and strays.

Both: nothing but ORD of the vault's policy is minted, and exactly the ORD
spent are burned. `pending` stays at or above zero.

**Closing the books.** When `Merge` or `Cancel` takes `pending` from above
zero to zero, the same transaction closes the books. The validity range is at
most 15 minutes. With `(A0, U0)` the window's opening balances and `(p_num,
p_den)` its price:
- `result = floor(((A' - A0) * p_num + (U' - U0) * p_den) / p_num)`, a value
  in lovelace.
- A negative result is a loss. It is charged to the period containing `t1`.
  Periods are consecutive `[start, end)` spans of `period_ms` from time 0.
  A later period replaces the stored one; an earlier or equal one adds to
  it. If the period's loss exceeds `max_loss_per_period`, `halted_until`
  becomes the period's end.
- `trade_after = t1 + withdraw_window_ms`, so depositors get a window to
  leave. The length limit stops a stranger pushing it far ahead.
- `pending = 0` and `window = None`.

If `pending` stays above zero, only `pending` changes.

**ChargeFees** (`pending = 0`; anyone; `S > 0`; `t0 >= last_fee_time`).
Mints `f = f_mgmt + f_perf` HPS to an output at `fee_recipient`, sets
`last_fee_time = t0` and updates `hwm`. A charge of zero shares is allowed
only while `hwm = 0` (the first charge, which sets it); otherwise anyone could
move `last_fee_time` forward for free and erase the management fee through
rounding. The state value does not fall.

### Fees

- Management: `f_mgmt = floor(S * mgmt_fee_bps * (t0 - last_fee_time) / (10000 * YEAR_MS))`.
- Performance: the growth measure is `g = isqrt(A * U) * 10^6 / S`, and 0 if
  `S`, `A` or `U` is 0. If `hwm > 0`, `g > hwm` and `0 < perf_fee_bps < 10000`,
  the fee share of the pool is `p = perf_fee_bps * (g - hwm) / (10000 * g)`,
  paid as `f_perf = floor(S * p / (1 - p))` new shares. The new `hwm` is
  `max(hwm, g)`. The first charge only sets `hwm`.

`g` measures growth of the geometric mean of the reserves per share, not
mark-to-market value. Profit from arbitrage raises it directly.

## Venues

- Feature 1 trades on [`order_book`](order-book.md), which is not listed in
  `venues`; the vault only checks the result.
- Feature 2 legs go to the approved Minswap V2 and SundaeSwap order
  credentials in `venues`.

## Invariants

1. Exactly one thread NFT exists; the state UTxO is the only UTxO that holds it.
2. Shares are minted only against deposits (pro rata, rounded down) or as fees
   computed from Settings rates.
3. An arbitrage leaves the pool with no less of either asset.
4. Pool value leaves the state only into legs at approved venues, whose
   receivers and canceller are the vault; at most the exposure caps are out at
   once; if every leg fills at its limits the pool loses nothing.
5. `pending` equals the ORD outstanding. Deposits, withdrawals and fee charges
   happen only when it is zero.
6. Every window ends by `window_end`; after it anyone can cancel and merge, and
   every close is followed by a withdrawal window.
7. Losses per period beyond the budget halt `Open` and `Arbitrage` to the
   period's end.

## Threat model

| Threat | Defence |
|---|---|
| Agent key leaked; attacker pays itself | `Arbitrage` must end with no less of either asset; `Open` sends value only to legs whose receivers are the vault; the agent's wallet pays the fee. |
| Leg that pays proceeds to the attacker | Venue `DataCheck` and adapter pin canceller and receivers to the vault. |
| Leg for an unlisted asset or pool | `only_allowed_assets_moved`; the adapters accept only ADA and tUSD, in the venue's pool or swap module. |
| One window drains the pool | `max_leg_lovelace` and `max_leg_token`. |
| Fill at a loss | Paired-limit rule; the window's result is charged to the period budget, and exceeding it halts trading. |
| Orders held for ever, blocking withdrawals | Every leg expires by `window_end`; anyone cancels and merges after it; a withdrawal window follows every close. |
| Trade while the operator has paused | `paused` checked on `Open`, `Arbitrage` and `Deposit`. |
| Junk tokens sent into the state UTxO | State value restricted to ADA, tUSD and the thread NFT; legs to ADA, tUSD and ORD. |
| Fee clock reset by zero-fee charges | Zero charges refused once `hwm` is set. |
| Drain a leg or return through another action | Marker hygiene. |
| A stranger stretches the close to push `trade_after` far ahead | Closing transactions are valid for at most 15 minutes. |
| Settings changed abruptly | Library Propose/Apply with a delay; the pending value is public. |

## Limits

Known limits of the design.

- The window's reference price comes from the agent's own limits, so a leaked
  key can understate a loss.
- `window_end` can lie up to `max_window_ms` after `Open`'s upper bound, and
  `Open` does not limit its validity range, so withdrawals can be blocked for
  that long.
- One ORD that never returns blocks withdrawals. There is no write-off.
- The performance fee measures `isqrt(A * U)` per share, so rebalancing can
  earn a fee after a loss.
- A `Merge` that brings nothing back is allowed, so anyone can occupy the
  state UTxO within a block.
- The first depositor can inflate the share price by donating to the vault.
- The agent can still trade at bad prices within its limits. The guardrails
  bound the damage and stop theft; they do not guarantee profit.
