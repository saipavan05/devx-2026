use aiken/builtin
use aiken/cbor
use aiken/collection/list
use aiken/crypto
use aiken/interval
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Spend, Transaction,
  find_input,
}
use contracts_library/smart_wallet/withdrawal_scripts/recipient_datum_logic.{
  Anything,
}
use handoff/dex.{MinswapOrderDatum, SundaeOrderDatum}
use handoff/fixtures.{
  ada_unit, agent, key_address, oref, settings, settings_name, settings_policy,
  signed_by, state, state_ref, state_utxo, thief, token_name, token_policy,
  vault_address, vault_hash, vault_tx, with_input, with_mint, with_output,
  with_redeemer,
}
use handoff/order
use handoff/types.{
  Arbitrage, AssetClass, ByState, Cancel, ChargeFees, Deposit, Init, Merge,
  MinswapV2, Open, OrderDatum, Sundae, VaultAction, VaultMint, VaultSettings,
  VaultSettingsDatum, VaultState, Window, Withdraw,
}
use handoff/vault_logic.{
  Params, is_state, ord_name, share_name, thread_name, validate_init,
  validate_state, validate_stray,
}

// The Handoff vault: one multivalidator whose hash is the share, thread and
// ORD minting policy, the vault spending script and the stake credential a
// SundaeSwap leg names as owner. See spec/vault.md.

validator vault(
  settings_policy: PolicyId,
  settings_name: AssetName,
  token_policy: PolicyId,
  token_name: AssetName,
  seed: OutputReference,
) {
  mint(redeemer: VaultMint, policy_id: PolicyId, tx: Transaction) {
    when redeemer is {
      Init ->
        validate_init(
          tx,
          policy_id,
          seed,
          Params { settings_policy, settings_name, token_policy, token_name },
        )
      // Every other mint or burn is decided by the state UTxO's spend.
      ByState -> list.any(tx.inputs, fn(i) { is_state(i.output, policy_id) })
    }
  }

  spend(
    _datum: Option<Data>,
    redeemer: VaultAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    expect Script(own_hash) = own_input.output.address.payment_credential
    if is_state(own_input.output, own_hash) {
      let params = Params {
        settings_policy,
        settings_name,
        token_policy,
        token_name,
      }
      validate_state(params, redeemer, own_input.output, own_hash, tx)
    } else {
      validate_stray(tx, own_hash)
    }
  }

  // A SundaeSwap order owned by `Script(vault)` is cancelled through a zero
  // withdrawal from this credential; the state's spend then decides.
  withdraw(_redeemer: Data, account: Credential, tx: Transaction) {
    expect Script(own_hash) = account
    list.any(tx.inputs, fn(i) { is_state(i.output, own_hash) })
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const seed = oref(7)

const ada = ada_unit

fn run(action: VaultAction, tx: Transaction) -> Bool {
  vault.spend(
    settings_policy,
    settings_name,
    token_policy,
    token_name,
    seed,
    None,
    action,
    state_ref,
    tx,
  )
}

fn run_mint(r: VaultMint, tx: Transaction) -> Bool {
  vault.mint(
    settings_policy,
    settings_name,
    token_policy,
    token_name,
    seed,
    r,
    vault_hash,
    tx,
  )
}

/// The Minswap pool's spot price in the fixtures: 5 100 tUSD per 10 000 ADA.
fn pool_window(start_lovelace: Int, window_end: Int) -> Window {
  fixtures.window(start_lovelace, 100 * ada, 5_100 * ada, 10_000 * ada, window_end)
}

fn books_open(st: VaultState) -> VaultState {
  VaultState { ..st, pending: 2, window: Some(pool_window(200 * ada, 600_000)) }
}

/// Settings without the deposit minimum, for the share arithmetic tests.
fn no_min(s: VaultSettings) -> VaultSettings {
  VaultSettings { ..s, min_deposit_lovelace: 0 }
}

/// Settings with a wide price band, for tests of the other Open rules.
fn wide(s: VaultSettings) -> VaultSettings {
  VaultSettings { ..s, max_price_deviation_bps: 1_000 }
}

// --- Init ---

fn init_tx(spend_seed: Bool) -> Transaction {
  let seed_input = Input {
    output_reference: if spend_seed {
      seed
    } else {
      oref(8)
    },
    output: Output {
      address: key_address(agent),
      value: assets.from_lovelace(10 * ada),
      datum: NoDatum,
      reference_script: None,
    },
  }
  Transaction {
    ..transaction.placeholder,
    inputs: [seed_input],
    outputs: [state_utxo(2 * ada, 0, state(0))],
    mint: assets.from_asset(vault_hash, thread_name, 1),
    validity_range: interval.between(0, 1_000),
  }
}

test init_mints_one_thread() {
  run_mint(Init, init_tx(True))
}

test init_without_seed() fail {
  run_mint(Init, init_tx(False))
}

test init_with_shares_outstanding() fail {
  let tx = init_tx(True)
  run_mint(
    Init,
    Transaction { ..tx, outputs: [state_utxo(2 * ada, 0, state(5))] },
  )
}

test init_with_books_open() fail {
  let tx = init_tx(True)
  run_mint(
    Init,
    Transaction {
      ..tx,
      outputs: [state_utxo(2 * ada, 0, books_open(state(0)))],
    },
  )
}

test init_halted() fail {
  let tx = init_tx(True)
  let st = VaultState { ..state(0), halted_until: 5 }
  run_mint(Init, Transaction { ..tx, outputs: [state_utxo(2 * ada, 0, st)] })
}

test init_with_markers() fail {
  let tx = init_tx(True) |> with_mint(ord_name, 1)
  run_mint(Init, tx)
}

test init_fee_clock_inside_validity() {
  let tx = init_tx(True)
  let st = VaultState { ..state(0), last_fee_time: 1_000 }
  run_mint(Init, Transaction { ..tx, outputs: [state_utxo(2 * ada, 0, st)] })
}

test redteam_init_fee_clock_before_validity() fail {
  // A clock at 0 would charge a year's fee since 1970 on the first charge.
  let tx = init_tx(True) |> fixtures.with_validity(500, 1_000)
  run_mint(Init, tx)
}

test redteam_init_fee_clock_after_validity() fail {
  let tx = init_tx(True)
  let st = VaultState { ..state(0), last_fee_time: 1_001 }
  run_mint(Init, Transaction { ..tx, outputs: [state_utxo(2 * ada, 0, st)] })
}

test redteam_init_state_with_stake_credential() fail {
  // Rewards on the pool's ADA would go to the thief.
  let tx = init_tx(True)
  expect [first] = tx.outputs
  run_mint(
    Init,
    Transaction {
      ..tx,
      outputs: [
        Output {
          ..first,
          address: address.with_delegation_key(vault_address(), thief),
        },
      ],
    },
  )
}

test mint_by_state_needs_state_input() fail {
  run_mint(ByState, init_tx(True))
}

// --- Deposit ---

// Pool: 100 ADA and 50 tUSD for 100 shares.
fn deposit_tx(da: Int, du: Int, minted: Int) -> Transaction {
  vault_tx(
    no_min(settings()),
    100 * ada,
    50 * ada,
    state(100 * ada),
    100 * ada + da,
    50 * ada + du,
    state(100 * ada + minted),
    1_000,
    2_000,
  )
    |> with_mint(share_name, minted)
}

test deposit_pro_rata() {
  run(Deposit, deposit_tx(10 * ada, 5 * ada, 10 * ada))
}

test deposit_overmint() fail {
  run(Deposit, deposit_tx(10 * ada, 5 * ada, 10 * ada + 1))
}

test deposit_short_token_side() fail {
  // Enough ADA but too little tUSD for the shares asked.
  run(Deposit, deposit_tx(10 * ada, 5 * ada - 1, 10 * ada))
}

test deposit_rounds_down() {
  // 3 lovelace and 1 tUSD unit: ratio limits shares to 2 (1 * 100/50).
  run(Deposit, deposit_tx(3, 1, 2))
}

test deposit_rounding_never_up() fail {
  run(Deposit, deposit_tx(3, 1, 3))
}

test deposit_first_into_empty_vault() {
  let tx = vault_tx(
    settings(),
    2 * ada,
    0,
    state(0),
    1_002 * ada,
    500 * ada,
    state(1_000 * ada),
    1_000,
    2_000,
  )
    |> with_mint(share_name, 1_000 * ada)
  run(Deposit, tx)
}

// Pool: 1 000 ADA and 500 tUSD for 1 000 shares; the minimum is 1 000 ADA.
fn min_deposit_tx(da: Int) -> Transaction {
  vault_tx(
    settings(),
    1_000 * ada,
    500 * ada,
    state(1_000 * ada),
    1_000 * ada + da,
    500 * ada + da / 2,
    state(1_000 * ada + da),
    1_000,
    2_000,
  )
    |> with_mint(share_name, da)
}

test deposit_at_minimum() {
  run(Deposit, min_deposit_tx(1_000 * ada))
}

test redteam_deposit_below_minimum() fail {
  run(Deposit, min_deposit_tx(1_000 * ada - 2))
}

test redteam_first_deposit_of_one_lovelace() fail {
  // One share for one lovelace would let the first depositor set the share
  // price for everyone after.
  let tx = vault_tx(settings(), 2 * ada, 0, state(0), 2 * ada + 1, 0, state(1), 0, 1)
    |> with_mint(share_name, 1)
  run(Deposit, tx)
}

fn first_deposit(da: Int) -> Transaction {
  vault_tx(no_min(settings()), 2 * ada, 0, state(0), 2 * ada + da, 0, state(da), 1_000, 2_000)
    |> with_mint(share_name, da)
}

test first_deposit_at_share_floor() {
  run(Deposit, first_deposit(1_000_000))
}

test redteam_first_deposit_below_share_floor() fail {
  // Even with no deposit minimum in Settings.
  run(Deposit, first_deposit(999_999))
}

test redteam_first_deposit_takes_one_share() fail {
  // One share for 1 000 ADA would make every later deposit round down to
  // whole shares worth 1 000 ADA each, the remainder going to the holders.
  let tx =
    vault_tx(settings(), 2 * ada, 0, state(0), 1_002 * ada, 0, state(1), 1_000, 2_000)
      |> with_mint(share_name, 1)
  run(Deposit, tx)
}

test redteam_first_deposit_mints_one_short() fail {
  let tx =
    vault_tx(
      settings(),
      2 * ada,
      0,
      state(0),
      1_002 * ada,
      0,
      state(1_000 * ada - 1),
      1_000,
      2_000,
    )
      |> with_mint(share_name, 1_000 * ada - 1)
  run(Deposit, tx)
}

test deposit_while_paused() fail {
  let tx = vault_tx(
    no_min(fixtures.paused_settings()),
    100 * ada,
    50 * ada,
    state(100 * ada),
    110 * ada,
    55 * ada,
    state(110 * ada),
    1_000,
    2_000,
  )
    |> with_mint(share_name, 10 * ada)
  run(Deposit, tx)
}

test deposit_while_books_open() fail {
  let tx = vault_tx(
    no_min(settings()),
    100 * ada,
    50 * ada,
    books_open(state(100 * ada)),
    110 * ada,
    55 * ada,
    books_open(state(110 * ada)),
    1_000,
    2_000,
  )
    |> with_mint(share_name, 10 * ada)
  run(Deposit, tx)
}

test deposit_over_cap() fail {
  let s = no_min(fixtures.settings_with_cap(105 * ada))
  let tx = vault_tx(
    s,
    100 * ada,
    50 * ada,
    state(100 * ada),
    110 * ada,
    55 * ada,
    state(110 * ada),
    1_000,
    2_000,
  )
    |> with_mint(share_name, 10 * ada)
  run(Deposit, tx)
}

test deposit_mints_markers_too() fail {
  run(
    Deposit,
    deposit_tx(10 * ada, 5 * ada, 10 * ada) |> with_mint(ord_name, 1),
  )
}

// --- Withdraw ---

fn withdraw_tx(b: Int, a_out: Int, u_out: Int, paused: Bool) -> Transaction {
  let s = if paused {
    fixtures.paused_settings()
  } else {
    settings()
  }
  vault_tx(
    s,
    100 * ada,
    50 * ada,
    state(100 * ada),
    100 * ada - a_out,
    50 * ada - u_out,
    state(100 * ada - b),
    1_000,
    2_000,
  )
    |> with_mint(share_name, -b)
}

test withdraw_pro_rata() {
  run(Withdraw, withdraw_tx(10 * ada, 10 * ada, 5 * ada, False))
}

test withdraw_too_much() fail {
  run(Withdraw, withdraw_tx(10 * ada, 10 * ada + 1, 5 * ada, False))
}

test withdraw_rounds_down() {
  // 3 shares of 100 ADA-shares: 3 lovelace, 1.5 tUSD units rounds to 1.
  run(Withdraw, withdraw_tx(3, 3, 1, False))
}

test withdraw_rounding_never_up() fail {
  run(Withdraw, withdraw_tx(3, 3, 2, False))
}

test withdraw_while_paused_is_allowed() {
  run(Withdraw, withdraw_tx(10 * ada, 10 * ada, 5 * ada, True))
}

test withdraw_while_books_open() fail {
  let tx = vault_tx(
    settings(),
    100 * ada,
    50 * ada,
    books_open(state(100 * ada)),
    90 * ada,
    45 * ada,
    books_open(state(90 * ada)),
    1_000,
    2_000,
  )
    |> with_mint(share_name, -10 * ada)
  run(Withdraw, tx)
}

test withdraw_all() {
  run(Withdraw, withdraw_tx(100 * ada, 98 * ada, 50 * ada, False))
}

test withdraw_leaving_share_floor() {
  // 1 000 000 shares stay outstanding.
  run(Withdraw, withdraw_tx(99 * ada, 99 * ada, 49_500_000, False))
}

test redteam_withdraw_below_share_floor() fail {
  run(Withdraw, withdraw_tx(99 * ada + 1, 99 * ada + 1, 49_500_000, False))
}

test redteam_withdraw_down_to_one_share() fail {
  // The sole holder keeps one share and the 2 ADA minimum. A 1 000 ADA stray
  // merged next would make that share worth 1 002 ADA, and the next deposit
  // under 2 004 ADA would mint one share and leave half its value behind.
  let tx =
    vault_tx(
      settings(),
      1_002 * ada,
      0,
      state(1_000 * ada),
      2 * ada,
      0,
      state(1),
      1_000,
      2_000,
    )
      |> with_mint(share_name, -(1_000 * ada - 1))
  run(Withdraw, tx)
}

test withdraw_spending_a_return() fail {
  // A return may only be swept by Merge or Cancel.
  let tx = withdraw_tx(10 * ada, 10 * ada, 5 * ada, False)
    |> with_input(fixtures.return_input(oref(40), 2 * ada, 0))
  run(Withdraw, tx)
}

// --- Fees ---

fn fee_tx(
  st_in: VaultState,
  st_out: VaultState,
  lo: Int,
  minted: Int,
) -> Transaction {
  let tx = vault_tx(
    settings(),
    100 * ada,
    100 * ada,
    st_in,
    100 * ada,
    100 * ada,
    st_out,
    lo,
    lo + 1_000,
  )
  if minted == 0 {
    tx
  } else {
    tx
      |> with_mint(share_name, minted)
      |> with_output(
          Output {
            address: key_address(fixtures.treasury),
            value: assets.from_lovelace(2 * ada)
              |> assets.add(vault_hash, share_name, minted),
            datum: NoDatum,
            reference_script: None,
          },
        )
  }
}

test fees_management_for_a_year() {
  // 2% a year on 100e6 shares = 2e6 shares.
  let st_in = state(100 * ada)
  let t = vault_logic.year_ms
  let st_out = VaultState { ..st_in, shares: 102 * ada, last_fee_time: t }
  and {
    vault_logic.fee_shares(100 * ada, t, 200) == 2 * ada,
    run(ChargeFees, fee_tx(st_in, st_out, t, 2 * ada)),
  }
}

test fees_management_overcharge() fail {
  let st_in = state(100 * ada)
  let t = vault_logic.year_ms
  let st_out = VaultState { ..st_in, shares: 102 * ada + 1, last_fee_time: t }
  run(ChargeFees, fee_tx(st_in, st_out, t, 2 * ada + 1))
}

test redteam_fees_on_profit() fail {
  // There is no performance fee: a charge after a gain is the management fee
  // only.
  let st_in = state(100 * ada)
  let t = vault_logic.year_ms
  let st_out = VaultState { ..st_in, shares: 104 * ada, last_fee_time: t }
  run(ChargeFees, fee_tx(st_in, st_out, t, 4 * ada))
}

test fees_while_books_open() fail {
  let st_in = books_open(state(100 * ada))
  let t = vault_logic.year_ms
  let st_out = VaultState { ..st_in, shares: 102 * ada, last_fee_time: t }
  run(ChargeFees, fee_tx(st_in, st_out, t, 2 * ada))
}

test redteam_fees_to_wrong_recipient() fail {
  let st_in = state(100 * ada)
  let t = vault_logic.year_ms
  let st_out = VaultState { ..st_in, shares: 102 * ada, last_fee_time: t }
  let tx = vault_tx(
    settings(),
    100 * ada,
    100 * ada,
    st_in,
    100 * ada,
    100 * ada,
    st_out,
    t,
    t + 1_000,
  )
    |> with_mint(share_name, 2 * ada)
    |> with_output(
        Output {
          address: key_address(thief),
          value: assets.from_lovelace(2 * ada)
            |> assets.add(vault_hash, share_name, 2 * ada),
          datum: NoDatum,
          reference_script: None,
        },
      )
  run(ChargeFees, tx)
}

test redteam_fee_clock_reset() fail {
  // One millisecond of management fee rounds to zero shares; moving the fee
  // clock for nothing would erase the operator's income.
  let st_in = state(100 * ada)
  let st_out = VaultState { ..st_in, last_fee_time: 1 }
  run(ChargeFees, fee_tx(st_in, st_out, 1, 0))
}

test redteam_bloat_state_with_junk() fail {
  let tx = deposit_tx(10 * ada, 5 * ada, 10 * ada)
  expect [first, ..rest] = tx.outputs
  let junked = Output {
    ..first,
    value: assets.add(first.value, fixtures.junk_policy, "junk", 1),
  }
  run(Deposit, Transaction { ..tx, outputs: [junked, ..rest] })
}

// --- Arbitrage (F1) ---

// Two outside orders cross: X bids 0.5 tUSD per ADA unit, Y asks 0.4. The
// vault sells 10 ADA to X for 5 tUSD and buys 12.5 ADA from Y for 5 tUSD:
// +2.5 ADA, tUSD unchanged.
fn order_x() -> OrderDatum {
  fixtures.order_datum(VerificationKey(fixtures.treasury), 1, 1, 1, 2)
}

fn order_y() -> OrderDatum {
  fixtures.order_datum(VerificationKey(thief), 2, 5, 1, 3)
}

const x_ref = oref(11)

const y_ref = oref(12)

fn arbitrage_tx(
  st_in: VaultState,
  a2: Int,
  u2: Int,
  x_out: (Int, Int),
  y_out: (Int, Int),
) -> Transaction {
  vault_tx(settings(), 100 * ada, 50 * ada, st_in, a2, u2, st_in, 1_000, 2_000)
    |> with_input(
        fixtures.book_order_input(x_ref, order_x(), 5 * ada, 20 * ada),
      )
    |> with_input(fixtures.book_order_input(y_ref, order_y(), 50 * ada, 0))
    |> with_output(
        fixtures.book_order_continuation(x_ref, order_x(), x_out.1st, x_out.2nd),
      )
    |> with_output(
        fixtures.book_order_continuation(y_ref, order_y(), y_out.1st, y_out.2nd),
      )
    |> signed_by(agent)
}

fn honest_arbitrage() -> Transaction {
  arbitrage_tx(
    state(100 * ada),
    102_500_000,
    50 * ada,
    (15 * ada, 15 * ada),
    (37_500_000, 5 * ada),
  )
}

test arbitrage_fills_are_honest() {
  // Both fills satisfy the order book's own rule at the orders' prices.
  and {
    order.prices_valid(order_x()),
    order.prices_valid(order_y()),
    order.fill_valid(
      order_x(),
      fixtures.pair_value(5 * ada, 20 * ada),
      fixtures.pair_value(15 * ada, 15 * ada),
    ),
    order.fill_valid(
      order_y(),
      fixtures.pair_value(50 * ada, 0),
      fixtures.pair_value(37_500_000, 5 * ada),
    ),
  }
}

test arbitrage_ends_richer() {
  run(Arbitrage, honest_arbitrage())
}

test arbitrage_profit_in_token() {
  // Same crossing taken the other way round: tUSD up 1, ADA unchanged.
  run(
    Arbitrage,
    arbitrage_tx(
      state(100 * ada),
      100 * ada,
      51 * ada,
      (15 * ada, 15 * ada),
      (40 * ada, 4 * ada),
    ),
  )
}

test arbitrage_allowed_while_books_open() {
  let st = books_open(state(100 * ada))
  run(
    Arbitrage,
    arbitrage_tx(
      st,
      102_500_000,
      50 * ada,
      (15 * ada, 15 * ada),
      (37_500_000, 5 * ada),
    ),
  )
}

test redteam_arbitrage_poorer_in_lovelace() fail {
  // tUSD up 2 but ADA down 1 lovelace.
  run(
    Arbitrage,
    arbitrage_tx(
      state(100 * ada),
      100 * ada - 1,
      52 * ada,
      (15 * ada, 15 * ada),
      (40 * ada, 4 * ada),
    ),
  )
}

test redteam_arbitrage_poorer_in_token() fail {
  run(
    Arbitrage,
    arbitrage_tx(
      state(100 * ada),
      105 * ada,
      50 * ada - 1,
      (15 * ada, 15 * ada),
      (37_500_000, 5 * ada),
    ),
  )
}

test redteam_arbitrage_ends_equal() fail {
  run(
    Arbitrage,
    arbitrage_tx(
      state(100 * ada),
      100 * ada,
      50 * ada,
      (15 * ada, 15 * ada),
      (40 * ada, 4 * ada),
    ),
  )
}

test redteam_arbitrage_below_min_profit() fail {
  run(
    Arbitrage,
    arbitrage_tx(
      state(100 * ada),
      100 * ada + 999_999,
      50 * ada + 999_999,
      (15 * ada, 15 * ada),
      (40 * ada, 4 * ada),
    ),
  )
}

test redteam_arbitrage_mints_shares() fail {
  run(Arbitrage, honest_arbitrage() |> with_mint(share_name, 1))
}

test redteam_arbitrage_mints_markers() fail {
  run(Arbitrage, honest_arbitrage() |> with_mint(ord_name, 1))
}

test redteam_arbitrage_spends_marked_input() fail {
  let st = books_open(state(100 * ada))
  let tx = arbitrage_tx(
    st,
    102_500_000,
    50 * ada,
    (15 * ada, 15 * ada),
    (37_500_000, 5 * ada),
  )
    |> with_input(fixtures.return_input(oref(40), 2 * ada, 0))
  run(Arbitrage, tx)
}

test redteam_arbitrage_not_the_agent() fail {
  let tx = honest_arbitrage()
  run(Arbitrage, Transaction { ..tx, extra_signatories: [thief] })
}

test redteam_arbitrage_while_paused() fail {
  let tx = honest_arbitrage()
  run(
    Arbitrage,
    Transaction {
      ..tx,
      reference_inputs: [fixtures.settings_input(fixtures.paused_settings())],
    },
  )
}

test redteam_arbitrage_while_halted() fail {
  let st = VaultState { ..state(100 * ada), halted_until: 1_001 }
  run(
    Arbitrage,
    arbitrage_tx(
      st,
      102_500_000,
      50 * ada,
      (15 * ada, 15 * ada),
      (37_500_000, 5 * ada),
    ),
  )
}

test arbitrage_after_halt() {
  let st = VaultState { ..state(100 * ada), halted_until: 1_000 }
  run(
    Arbitrage,
    arbitrage_tx(
      st,
      102_500_000,
      50 * ada,
      (15 * ada, 15 * ada),
      (37_500_000, 5 * ada),
    ),
  )
}

test redteam_arbitrage_rewrites_state() fail {
  // Profit taken, and the loss record wiped on the way.
  let st_in = VaultState { ..state(100 * ada), period_loss: 5 * ada }
  let tx = arbitrage_tx(
    st_in,
    102_500_000,
    50 * ada,
    (15 * ada, 15 * ada),
    (37_500_000, 5 * ada),
  )
  expect [first, ..rest] = tx.outputs
  let d: Data = VaultState { ..st_in, period_loss: 0 }
  run(
    Arbitrage,
    Transaction {
      ..tx,
      outputs: [Output { ..first, datum: InlineDatum(d) }, ..rest],
    },
  )
}

// --- Open (F2) ---

// Vault 200 ADA / 100 tUSD. Leg M (Minswap): 20 ADA for at least 10 tUSD,
// batcher fee 2 ADA, expiry 600 000, no tip; holds 24 ADA. The pool pays
// 10.149162 tUSD for 20 ADA, so 10 lies inside the 3 % band. Leg S (Sundae):
// 10 tUSD for at least 24 ADA, budget 1 ADA; holds 3 ADA and 10 tUSD. The pool
// pays 24.268292 ADA. If both fill: +24 - 20 - 2 - 1 = +1 ADA, tUSD +0. The
// window records the Minswap pool's spot price, the first leg's.

fn m_datum() -> MinswapOrderDatum {
  fixtures.minswap_datum(True, 20 * ada, 10 * ada, 2 * ada, Some((600_000, 0)))
}

fn s_datum() -> SundaeOrderDatum {
  fixtures.sundae_datum(False, 10 * ada, 24 * ada, ada)
}

fn m_leg() -> Output {
  fixtures.minswap_leg(m_datum(), True, 20 * ada)
}

fn s_leg() -> Output {
  fixtures.sundae_leg(s_datum(), False, 10 * ada)
}

fn good_window() -> Window {
  pool_window(200 * ada, 600_000)
}

fn open_tx_with(
  s: VaultSettings,
  st_in: VaultState,
  legs: List<Output>,
  w: Window,
  n: Int,
) -> Transaction {
  let held_a = list.foldl(
    legs,
    0,
    fn(l, acc) { acc + assets.lovelace_of(l.value) },
  )
  let held_u = list.foldl(
    legs,
    0,
    fn(l, acc) { acc + assets.quantity_of(l.value, token_policy, token_name) },
  )
  let tx = vault_tx(
    s,
    200 * ada,
    100 * ada,
    st_in,
    200 * ada - held_a,
    100 * ada - held_u,
    VaultState { ..st_in, pending: n, window: Some(w) },
    1_000,
    2_000,
  )
  list.foldl(legs, tx, fn(l, t) { with_output(t, l) })
    |> with_mint(ord_name, n)
    |> signed_by(agent)
}

fn open_tx(legs: List<Output>, w: Window) -> Transaction {
  open_tx_with(settings(), state(200 * ada), legs, w, list.length(legs))
}

fn honest_open() -> Transaction {
  open_tx([m_leg(), s_leg()], good_window())
}

/// Settings whose venue rules accept any datum, so only the adapters guard.
fn permissive() -> VaultSettings {
  VaultSettings {
    ..settings(),
    venues: [
      Pair(
        Script(fixtures.minswap_hash),
        MinswapV2 { rule: Anything, lp_asset: fixtures.lp_asset() },
      ),
      Pair(
        Script(fixtures.sundae_hash),
        Sundae {
          rule: Anything,
          swap_module: fixtures.swap_module,
          other_constraints: fixtures.fairness(),
          pool_nft: fixtures.sundae_pool_nft(),
          price_num: fixtures.sundae_price_num,
          price_den: fixtures.sundae_price_den,
          fee_bps: 50,
        },
      ),
    ],
  }
}

fn open_permissive(legs: List<Output>) -> Transaction {
  open_tx_with(permissive(), state(200 * ada), legs, good_window(), 2)
}

fn replace_field(d: Data, ix: Int, new: Data) -> Data {
  let c = builtin.un_constr_data(d)
  builtin.constr_data(
    c.1st,
    list.indexed_map(
      c.2nd,
      fn(i, f) {
        if i == ix {
          new
        } else {
          f
        }
      },
    ),
  )
}

test open_two_legs() {
  run(Open, honest_open())
}

test open_mint_by_state() {
  run_mint(ByState, honest_open())
}

test open_two_legs_under_permissive_rules() {
  run(Open, open_permissive([m_leg(), s_leg()]))
}

fn open_wide(legs: List<Output>) -> Transaction {
  open_tx_with(wide(settings()), state(200 * ada), legs, good_window(), 2)
}

test open_profit_in_token() {
  let m = fixtures.minswap_datum(
    True,
    20 * ada,
    11 * ada,
    2 * ada,
    Some((600_000, 0)),
  )
  let s = fixtures.sundae_datum(False, 10 * ada, 23 * ada, ada)
  run(
    Open,
    open_wide(
      [
        fixtures.minswap_leg(m, True, 20 * ada),
        fixtures.sundae_leg(s, False, 10 * ada),
      ],
    ),
  )
}

test open_window_at_its_longest() {
  // window_end = lower bound + max_window_ms.
  run(Open, open_tx([m_leg(), s_leg()], pool_window(200 * ada, 601_000)))
}

// --- Open: price band, leg cap, tip, validity ---

fn s_leg_min(minimum: Int) -> Output {
  fixtures.sundae_leg(fixtures.sundae_datum(False, 10 * ada, minimum, ada), False, 10 * ada)
}

fn m_leg_min(minimum: Int) -> Output {
  fixtures.minswap_leg(
    fixtures.minswap_datum(True, 20 * ada, minimum, 2 * ada, Some((600_000, 0))),
    True,
    20 * ada,
  )
}

/// Settings where any leg that loses nothing is enough, so a limit at the low
/// edge of the band can be tried.
fn no_min_profit() -> VaultSettings {
  VaultSettings { ..settings(), min_profit_lovelace: 0, min_profit_token: 0 }
}

test open_sundae_limit_at_band_top() {
  // 24.268292 ADA * 1.03 = 24.996340.
  run(Open, open_tx([m_leg(), s_leg_min(24_996_340)], good_window()))
}

test redteam_open_sundae_limit_above_band() fail {
  // A limit the pool will not meet: the leg never fills.
  run(Open, open_tx([m_leg(), s_leg_min(24_996_341)], good_window()))
}

test open_sundae_limit_at_band_bottom() {
  // 24.268292 ADA * 0.97, rounded up = 23.540244.
  run(
    Open,
    open_tx_with(
      no_min_profit(),
      state(200 * ada),
      [m_leg(), s_leg_min(23_540_244)],
      good_window(),
      2,
    ),
  )
}

test redteam_open_sundae_limit_below_band() fail {
  // A limit far under the market lets a filler take the difference.
  run(
    Open,
    open_tx_with(
      no_min_profit(),
      state(200 * ada),
      [m_leg(), s_leg_min(23_540_243)],
      good_window(),
      2,
    ),
  )
}

test open_minswap_limit_at_band_top() {
  // 10.149162 tUSD * 1.03 = 10.453636.
  run(Open, open_tx([m_leg_min(10_453_636), s_leg()], good_window()))
}

test redteam_open_minswap_limit_above_band() fail {
  run(Open, open_tx([m_leg_min(10_453_637), s_leg()], good_window()))
}

test redteam_open_band_against_spot_not_size() fail {
  // At the spot price (0.51) 20 ADA buys 10.2 tUSD, but the pool pays less
  // for an order this size after its fee; 10.48 is out of band.
  run(Open, open_tx([m_leg_min(10_480_000), s_leg()], good_window()))
}

test redteam_open_without_pool() fail {
  run(Open, honest_open() |> fixtures.with_pools([]))
}

test redteam_open_without_sundae_pool() fail {
  run(Open, honest_open() |> fixtures.with_pools([fixtures.minswap_pool()]))
}

/// Settings with a third venue whose pool exists nowhere.
fn ghost_venue_settings() -> VaultSettings {
  let s = settings()
  VaultSettings {
    ..s,
    venues: list.concat(
      s.venues,
      [
        Pair(
          Script(#"abababababababababababababababababababababababababababab"),
          Sundae {
            rule: fixtures.sundae_rule(),
            swap_module: fixtures.swap_module,
            other_constraints: fixtures.fairness(),
            pool_nft: AssetClass {
              policy: #"cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd",
              name: "none",
            },
            price_num: 41,
            price_den: 100,
            fee_bps: 50,
          },
        ),
      ],
    ),
  }
}

test redteam_open_with_venue_pool_missing() fail {
  // No leg trades there, but the close would need that pool, so the window
  // could never close.
  run(Open, honest_open() |> with_settings(ghost_venue_settings()))
}

test redteam_open_pool_of_other_pair() fail {
  // A pool with the Minswap NFT but another token as asset B.
  let pool = fixtures.minswap_pool()
  expect InlineDatum(raw) = pool.output.datum
  let other: Data = AssetClass { policy: fixtures.junk_policy, name: "x" }
  let d = replace_field(raw, 2, other)
  let fake = Input { ..pool, output: Output { ..pool.output, datum: InlineDatum(d) } }
  run(Open, honest_open() |> fixtures.with_pools([fake, fixtures.sundae_pool()]))
}

test redteam_open_pool_without_nft() fail {
  // A look-alike UTxO with the right datum but no pool NFT.
  let pool = fixtures.minswap_pool()
  let fake = Input {
    ..pool,
    output: Output { ..pool.output, value: fixtures.pair_value(10_000 * ada, 5_100 * ada) },
  }
  run(Open, honest_open() |> fixtures.with_pools([fake, fixtures.sundae_pool()]))
}

test redteam_open_against_pushed_pool_records_its_price() fail {
  // Limits priced at a pool pushed to 0.30 do not fit the real pool.
  let pushed = fixtures.minswap_pool_at(10_000 * ada, 3_000 * ada)
  run(
    Open,
    open_tx([m_leg_min(5_900_000), s_leg()], good_window())
      |> fixtures.with_pools([pushed, fixtures.sundae_pool()]),
  )
}

test redteam_open_records_leg_price() fail {
  // The mediant of the legs' own limits is no longer the window's price.
  run(
    Open,
    open_tx(
      [m_leg(), s_leg()],
      fixtures.window(200 * ada, 100 * ada, 20 * ada, 44 * ada, 600_000),
    ),
  )
}

test open_sundae_first_records_sundae_price() {
  run(
    Open,
    open_tx(
      [s_leg(), m_leg()],
      fixtures.window(200 * ada, 100 * ada, 41, 100, 600_000),
    ),
  )
}

test redteam_open_cancel_tip() fail {
  // Any tip lets whoever cancels the expired order keep it.
  let m = fixtures.minswap_datum(True, 20 * ada, 10 * ada, 2 * ada, Some((600_000, 1)))
  run(Open, open_tx([fixtures.minswap_leg(m, True, 20 * ada), s_leg()], good_window()))
}

// Three legs: M with a 1 ADA batcher fee, two S legs of 5 tUSD each for 12
// ADA (the pool pays 12.134146). If all fill: +24 - 20 - 1 - 2 = +1 ADA.
fn three_legs() -> List<Output> {
  let m = fixtures.minswap_datum(True, 20 * ada, 10 * ada, ada, Some((600_000, 0)))
  let s = fixtures.sundae_datum(False, 5 * ada, 12 * ada, ada)
  [
    fixtures.minswap_leg(m, True, 20 * ada),
    fixtures.sundae_leg(s, False, 5 * ada),
    fixtures.sundae_leg(s, False, 5 * ada),
  ]
}

test open_three_legs_when_allowed() {
  let s = VaultSettings { ..settings(), max_legs_per_window: 3 }
  run(Open, open_tx_with(s, state(200 * ada), three_legs(), good_window(), 3))
}

test redteam_open_third_leg() fail {
  run(Open, open_tx(three_legs(), good_window()))
}

test open_validity_at_limit() {
  run(Open, honest_open() |> fixtures.with_validity(1_000, 901_000))
}

test redteam_open_long_validity() fail {
  run(Open, honest_open() |> fixtures.with_validity(1_000, 901_001))
}

test redteam_open_window_from_far_upper_bound() fail {
  // A window measured from an upper bound a day and a half ahead would lock
  // depositors in for that long.
  let far = 100_000_000_000
  let m = fixtures.minswap_datum(True, 20 * ada, 10 * ada, 2 * ada, Some((far + 600_000, 0)))
  let tx = open_tx(
      [fixtures.minswap_leg(m, True, 20 * ada), s_leg()],
      pool_window(200 * ada, far + 600_000),
    )
    |> fixtures.with_validity(1_000, far)
  run(Open, tx)
}

test redteam_open_receiver_not_vault() fail {
  let m = MinswapOrderDatum {
    ..m_datum(),
    success_receiver: key_address(agent),
  }
  run(
    Open,
    open_tx([fixtures.minswap_leg(m, True, 20 * ada), s_leg()], good_window()),
  )
}

test redteam_open_receiver_not_vault_rule_lax() fail {
  let m = MinswapOrderDatum {
    ..m_datum(),
    success_receiver: key_address(agent),
  }
  run(Open, open_permissive([fixtures.minswap_leg(m, True, 20 * ada), s_leg()]))
}

test redteam_open_refund_receiver_not_vault_rule_lax() fail {
  let m = MinswapOrderDatum { ..m_datum(), refund_receiver: key_address(agent) }
  run(Open, open_permissive([fixtures.minswap_leg(m, True, 20 * ada), s_leg()]))
}

test redteam_open_canceller_not_vault() fail {
  let m = MinswapOrderDatum { ..m_datum(), canceller: dex.OAMSignature(agent) }
  run(
    Open,
    open_tx([fixtures.minswap_leg(m, True, 20 * ada), s_leg()], good_window()),
  )
}

test redteam_open_canceller_not_vault_rule_lax() fail {
  let m = MinswapOrderDatum { ..m_datum(), canceller: dex.OAMSignature(agent) }
  run(Open, open_permissive([fixtures.minswap_leg(m, True, 20 * ada), s_leg()]))
}

test redteam_open_minswap_receiver_datum_unpinned() fail {
  // The adapter does not read the receiver datum; the venue rule does.
  let m = MinswapOrderDatum {
    ..m_datum(),
    success_receiver_datum: dex.EODNoDatum,
  }
  run(
    Open,
    open_tx([fixtures.minswap_leg(m, True, 20 * ada), s_leg()], good_window()),
  )
}

test redteam_open_sundae_owner_not_vault_rule_lax() fail {
  let s = SundaeOrderDatum {
    ..s_datum(),
    owner: builtin.constr_data(0, [builtin.b_data(agent)]),
  }
  run(Open, open_permissive([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)]))
}

test redteam_open_sundae_destination_not_vault_rule_lax() fail {
  let s = SundaeOrderDatum {
    ..s_datum(),
    destination: dex.Fixed {
      address: key_address(agent),
      datum: builtin.constr_data(1, []),
    },
  }
  run(Open, open_permissive([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)]))
}

test redteam_open_sundae_breaks_rule() fail {
  // Another config token: the adapter accepts it, the venue rule does not.
  let config: Data = #"00"
  let s = SundaeOrderDatum { ..s_datum(), config }
  run(
    Open,
    open_tx([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)], good_window()),
  )
}

test redteam_open_limits_lose_if_both_fill() fail {
  // 22 ADA back for 20 ADA out plus 3 ADA of fees.
  let s = fixtures.sundae_datum(False, 10 * ada, 22 * ada, ada)
  run(Open, open_wide([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)]))
}

/// Legs M (20 ADA for `m_tusd`) and S (10 tUSD for `s_ada`), both in band.
fn paired(m_tusd: Int, s_ada: Int) -> Transaction {
  let m = fixtures.minswap_datum(True, 20 * ada, m_tusd, 2 * ada, Some((600_000, 0)))
  let s = fixtures.sundae_datum(False, 10 * ada, s_ada, ada)
  open_wide(
    [
      fixtures.minswap_leg(m, True, 20 * ada),
      fixtures.sundae_leg(s, False, 10 * ada),
    ],
  )
}

test open_ada_profit_token_even() {
  // +2 ADA and tUSD +0 if both fill.
  run(Open, paired(10 * ada, 25 * ada))
}

test redteam_open_token_side_loses() fail {
  // +2 ADA back, but 1 tUSD unit short if both fill.
  run(Open, paired(10 * ada - 1, 25 * ada))
}

test redteam_open_equal_without_min_profit() fail {
  let s = fixtures.sundae_datum(False, 10 * ada, 23 * ada, ada)
  run(Open, open_wide([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)]))
}

test redteam_open_over_lovelace_cap() fail {
  let s = VaultSettings { ..settings(), max_leg_lovelace: 27 * ada - 1 }
  run(
    Open,
    open_tx_with(s, state(200 * ada), [m_leg(), s_leg()], good_window(), 2),
  )
}

test open_at_lovelace_cap() {
  let s = VaultSettings { ..settings(), max_leg_lovelace: 27 * ada }
  run(
    Open,
    open_tx_with(s, state(200 * ada), [m_leg(), s_leg()], good_window(), 2),
  )
}

test redteam_open_over_token_cap() fail {
  let s = VaultSettings { ..settings(), max_leg_token: 10 * ada - 1 }
  run(
    Open,
    open_tx_with(s, state(200 * ada), [m_leg(), s_leg()], good_window(), 2),
  )
}

test redteam_open_batcher_fee_over_cap() fail {
  let s = VaultSettings { ..settings(), max_batcher_fee: 2 * ada - 1 }
  run(
    Open,
    open_tx_with(s, state(200 * ada), [m_leg(), s_leg()], good_window(), 2),
  )
}

test redteam_open_sundae_budget_over_cap() fail {
  let s = fixtures.sundae_datum(False, 10 * ada, 26 * ada, 3 * ada)
  run(Open, open_wide([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)]))
}

test redteam_open_expiry_past_window() fail {
  let m = fixtures.minswap_datum(
    True,
    20 * ada,
    10 * ada,
    2 * ada,
    Some((600_001, 0)),
  )
  run(
    Open,
    open_tx([fixtures.minswap_leg(m, True, 20 * ada), s_leg()], good_window()),
  )
}

test redteam_open_minswap_without_expiry() fail {
  let m = fixtures.minswap_datum(True, 20 * ada, 10 * ada, 2 * ada, None)
  run(Open, open_permissive([fixtures.minswap_leg(m, True, 20 * ada), s_leg()]))
}

test redteam_open_window_too_long() fail {
  run(Open, open_tx([m_leg(), s_leg()], pool_window(200 * ada, 601_001)))
}

test redteam_open_while_books_open() fail {
  let st = VaultState { ..books_open(state(200 * ada)), window: None }
  run(Open, open_tx_with(settings(), st, [m_leg(), s_leg()], good_window(), 2))
}

test redteam_open_inside_withdraw_window() fail {
  let st = VaultState { ..state(200 * ada), trade_after: 1_001 }
  run(Open, open_tx_with(settings(), st, [m_leg(), s_leg()], good_window(), 2))
}

test open_after_withdraw_window() {
  let st = VaultState { ..state(200 * ada), trade_after: 1_000 }
  run(Open, open_tx_with(settings(), st, [m_leg(), s_leg()], good_window(), 2))
}

test redteam_open_while_paused() fail {
  run(
    Open,
    open_tx_with(
      fixtures.paused_settings(),
      state(200 * ada),
      [m_leg(), s_leg()],
      good_window(),
      2,
    ),
  )
}

test redteam_open_while_halted() fail {
  let st = VaultState { ..state(200 * ada), halted_until: 1_001 }
  run(Open, open_tx_with(settings(), st, [m_leg(), s_leg()], good_window(), 2))
}

test redteam_open_not_the_agent() fail {
  let tx = honest_open()
  run(Open, Transaction { ..tx, extra_signatories: [thief] })
}

test redteam_open_one_leg() fail {
  let m = fixtures.minswap_datum(
    True,
    20 * ada,
    30 * ada,
    2 * ada,
    Some((600_000, 0)),
  )
  run(Open, open_tx([fixtures.minswap_leg(m, True, 20 * ada)], good_window()))
}

test redteam_open_leg_without_ord() fail {
  // The second ORD goes to the agent instead of into leg S.
  let bare = Output { ..s_leg(), value: fixtures.pair_value(3 * ada, 10 * ada) }
  let tx = open_tx_with(
    settings(),
    state(200 * ada),
    [m_leg(), bare],
    good_window(),
    2,
  )
    |> with_output(
        Output {
          address: key_address(agent),
          value: assets.from_asset(vault_hash, ord_name, 1),
          datum: NoDatum,
          reference_script: None,
        },
      )
  run(Open, tx)
}

test redteam_open_leg_with_two_ords() fail {
  let double = Output {
    ..s_leg(),
    value: assets.add(s_leg().value, vault_hash, ord_name, 1),
  }
  run(
    Open,
    open_tx_with(
      settings(),
      state(200 * ada),
      [m_leg(), double],
      good_window(),
      3,
    ),
  )
}

test redteam_open_extra_ord_minted() fail {
  let tx = honest_open()
    |> with_mint(ord_name, 1)
    |> with_output(
        Output {
          address: key_address(agent),
          value: assets.from_asset(vault_hash, ord_name, 1),
          datum: NoDatum,
          reference_script: None,
        },
      )
  run(Open, tx)
}

test redteam_open_leg_at_unapproved_venue() fail {
  let rogue = Output {
    ..s_leg(),
    address: address.from_script(fixtures.rogue_venue_hash),
  }
  run(Open, open_tx([m_leg(), rogue], good_window()))
}

test redteam_open_side_payment() fail {
  // 5 ADA more leaves the state, to the agent.
  let tx = honest_open()
  expect [first, ..rest] = tx.outputs
  let skimmed = Output {
    ..first,
    value: assets.add(first.value, "", "", -5 * ada),
  }
  let tx = Transaction { ..tx, outputs: [skimmed, ..rest] }
    |> with_output(
        Output {
          address: key_address(agent),
          value: assets.from_lovelace(5 * ada),
          datum: NoDatum,
          reference_script: None,
        },
      )
  run(Open, tx)
}

test redteam_open_wrong_price_recorded() fail {
  run(
    Open,
    open_tx(
      [m_leg(), s_leg()],
      fixtures.window(200 * ada, 100 * ada, 20 * ada, 40 * ada, 600_000),
    ),
  )
}

test redteam_open_wrong_start_recorded() fail {
  run(Open, open_tx([m_leg(), s_leg()], pool_window(190 * ada, 600_000)))
}

test redteam_open_pending_understated() fail {
  let tx = honest_open()
  expect [first, ..rest] = tx.outputs
  let d: Data = VaultState {
    ..state(200 * ada),
    pending: 1,
    window: Some(good_window()),
  }
  run(
    Open,
    Transaction {
      ..tx,
      outputs: [Output { ..first, datum: InlineDatum(d) }, ..rest],
    },
  )
}

test redteam_open_wrong_pool() fail {
  let m = MinswapOrderDatum {
    ..m_datum(),
    lp_asset: AssetClass { policy: fixtures.junk_policy, name: "LP" },
  }
  run(Open, open_permissive([fixtures.minswap_leg(m, True, 20 * ada), s_leg()]))
}

test redteam_open_swap_all() fail {
  let base = m_datum()
  let m = MinswapOrderDatum {
    ..base,
    step: dex.SwapExactIn {
      a_to_b_direction: True,
      swap_amount_option: dex.SAOAll(0),
      minimum_receive: 10 * ada,
      killable: False,
    },
  }
  run(Open, open_permissive([fixtures.minswap_leg(m, True, 20 * ada), s_leg()]))
}

test redteam_open_other_minswap_step() fail {
  // A StopLoss step (constructor 1) instead of SwapExactIn.
  let d: Data = m_datum()
  let step: Data = builtin.constr_data(
    1,
    [
      builtin.constr_data(1, []),
      builtin.constr_data(0, [builtin.i_data(20 * ada)]),
      builtin.i_data(10 * ada),
    ],
  )
  let raw = replace_field(d, 6, step)
  let leg = fixtures.leg(fixtures.minswap_address(), raw, 24 * ada, 0)
  run(Open, open_permissive([leg, s_leg()]))
}

test redteam_open_negative_offer() fail {
  // A negative offer would make the paired-limit arithmetic look better.
  let m = fixtures.minswap_datum(
    False,
    -10 * ada,
    1,
    2 * ada,
    Some((600_000, 0)),
  )
  run(Open, open_permissive([fixtures.minswap_leg(m, False, 0), s_leg()]))
}

test redteam_open_sundae_extra_module() fail {
  let base = s_datum()
  let extra: Data = Void
  let s = SundaeOrderDatum {
    ..base,
    constraints: list.concat(base.constraints, [(#"01", extra)]),
  }
  run(Open, open_permissive([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)]))
}

test redteam_open_sundae_other_swap_module() fail {
  let base = s_datum()
  expect [(_, params), ..rest] = base.constraints
  let s = SundaeOrderDatum { ..base, constraints: [(#"02", params), ..rest] }
  run(Open, open_permissive([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)]))
}

test redteam_open_sundae_other_asset() fail {
  // Offers tUSD for a junk token instead of ADA.
  let base = s_datum()
  expect [(module, _), ..rest] = base.constraints
  let junk = AssetClass { policy: fixtures.junk_policy, name: "x" }
  let o: Data = [(fixtures.usd(), 10 * ada)]
  let r: Data = [(junk, 24 * ada)]
  let swap = builtin.constr_data(2, [o, r])
  let s = SundaeOrderDatum { ..base, constraints: [(module, swap), ..rest] }
  run(Open, open_permissive([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)]))
}

test redteam_open_sundae_withdrawal_step() fail {
  // Constructor 1 of the swap module's parameters is not a swap.
  let base = s_datum()
  expect [(module, params), ..rest] = base.constraints
  let swap = builtin.constr_data(1, builtin.un_constr_data(params).2nd)
  let s = SundaeOrderDatum { ..base, constraints: [(module, swap), ..rest] }
  run(Open, open_permissive([m_leg(), fixtures.sundae_leg(s, False, 10 * ada)]))
}

test redteam_open_leg_with_junk_token() fail {
  let junked = Output {
    ..s_leg(),
    value: assets.add(s_leg().value, fixtures.junk_policy, "x", 1),
  }
  run(Open, open_tx([m_leg(), junked], good_window()))
}

test redteam_open_leg_short_of_offer() fail {
  // Leg M holds 21 ADA: less than its 20 ADA offer plus 2 ADA fee.
  let short = Output {
    ..m_leg(),
    value: assets.add(m_leg().value, "", "", -3 * ada),
  }
  run(Open, open_tx([short, s_leg()], good_window()))
}

test redteam_open_leg_datum_by_hash() fail {
  let hashed = Output {
    ..s_leg(),
    datum: transaction.DatumHash(fixtures.return_datum_hash),
  }
  run(Open, open_tx([m_leg(), hashed], good_window()))
}

test redteam_open_unlisted_asset() fail {
  run(
    Open,
    open_tx_with(
      fixtures.settings_without_assets(),
      state(200 * ada),
      [m_leg(), s_leg()],
      good_window(),
      2,
    ),
  )
}

// --- Merge, Cancel and closing the books ---

// The window of `honest_open`: the state holds 173 ADA and 90 tUSD while the
// two legs are out. Returns: leg M filled (2 ADA deposit + 10 tUSD) or killed
// (22 ADA after the batcher fee); leg S filled (26 ADA).

fn open_books() -> VaultState {
  books_open(state(200 * ada))
}

fn m_filled() -> Input {
  fixtures.return_input(oref(21), 2 * ada, 10 * ada)
}

fn m_killed() -> Input {
  fixtures.return_input(oref(21), 22 * ada, 0)
}

fn s_filled() -> Input {
  fixtures.return_input(oref(22), 26 * ada, 0)
}

fn m_live() -> Input {
  fixtures.leg_input(oref(31), m_leg())
}

fn s_live() -> Input {
  fixtures.leg_input(oref(32), s_leg())
}

fn settle_tx(
  action: VaultAction,
  st_in: VaultState,
  inputs: List<Input>,
  a2: Int,
  u2: Int,
  st_out: VaultState,
  lo: Int,
  hi: Int,
  burn: Int,
) -> Transaction {
  let tx = vault_tx(
    settings(),
    173 * ada,
    90 * ada,
    st_in,
    a2,
    u2,
    st_out,
    lo,
    hi,
  )
  let tx = list.foldl(inputs, tx, fn(i, t) { with_input(t, i) })
  let tx = if burn == 0 {
    tx
  } else {
    with_mint(tx, ord_name, -burn)
  }
  with_redeemer(tx, Spend(state_ref), action)
}

fn closed(
  st: VaultState,
  period_end: Int,
  period_loss: Int,
  halted_until: Int,
  trade_after: Int,
) -> VaultState {
  VaultState {
    ..st,
    pending: 0,
    window: None,
    period_end,
    period_loss,
    halted_until,
    trade_after,
  }
}

const day = 86_400_000

test merge_one_return_keeps_books_open() {
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled()],
      175 * ada,
      100 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    ),
  )
}

test merge_mint_by_state() {
  run_mint(
    ByState,
    settle_tx(
      Merge,
      open_books(),
      [m_filled()],
      175 * ada,
      100 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    ),
  )
}

test redteam_merge_keeps_return_value() fail {
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled()],
      175 * ada - 1,
      100 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    ),
  )
}

test redteam_merge_keeps_return_token() fail {
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled()],
      175 * ada,
      100 * ada - 1,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    ),
  )
}

test redteam_merge_without_burning() fail {
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled()],
      175 * ada,
      100 * ada,
      open_books(),
      1_000,
      2_000,
      0,
    ),
  )
}

test redteam_merge_pending_not_reduced() fail {
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled()],
      175 * ada,
      100 * ada,
      open_books(),
      1_000,
      2_000,
      1,
    ),
  )
}

test redteam_merge_spends_live_leg() fail {
  // Even with the leg's whole value going to the state, a live leg may be
  // spent only under Cancel.
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_live()],
      197 * ada,
      90 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    ),
  )
}

test redteam_deposit_spends_live_leg() fail {
  let tx = deposit_tx(10 * ada, 5 * ada, 10 * ada)
    |> with_input(m_live())
  run(Deposit, tx)
}

test redteam_merge_closes_books_early() fail {
  // One return merged, yet the books are marked closed.
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled()],
      175 * ada,
      100 * ada,
      closed(open_books(), day, 0, 0, 601_000),
      700_000,
      701_000,
      1,
    ),
  )
}

test merge_closes_books_with_profit() {
  // 201 ADA and 100 tUSD against 200 and 100 at the open: +1 ADA.
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled(), s_filled()],
      201 * ada,
      100 * ada,
      closed(open_books(), day, 0, 0, 1_301_000),
      700_000,
      701_000,
      2,
    ),
  )
}

test merge_close_keeps_period_loss_on_profit() {
  let st = VaultState { ..open_books(), period_end: day, period_loss: 5 * ada }
  run(
    Merge,
    settle_tx(
      Merge,
      st,
      [m_filled(), s_filled()],
      201 * ada,
      100 * ada,
      closed(st, day, 5 * ada, 0, 1_301_000),
      700_000,
      701_000,
      2,
    ),
  )
}

test redteam_close_without_withdraw_window() fail {
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled(), s_filled()],
      201 * ada,
      100 * ada,
      closed(open_books(), day, 0, 0, 0),
      700_000,
      701_000,
      2,
    ),
  )
}

test close_with_validity_at_limit() {
  let hi = 700_000 + vault_logic.max_validity_ms
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled(), s_filled()],
      201 * ada,
      100 * ada,
      closed(open_books(), day, 0, 0, hi + 600_000),
      700_000,
      hi,
      2,
    ),
  )
}

test redteam_close_with_long_validity() fail {
  // A stranger stretching the range to block the agent for a day.
  let hi = 700_001 + vault_logic.max_validity_ms
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled(), s_filled()],
      201 * ada,
      100 * ada,
      closed(open_books(), day, 0, 0, hi + 600_000),
      700_000,
      hi,
      2,
    ),
  )
}

test redteam_close_keeps_window() fail {
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled(), s_filled()],
      201 * ada,
      100 * ada,
      VaultState {
        ..closed(open_books(), day, 0, 0, 1_301_000),
        window: open_books().window,
      },
      700_000,
      701_000,
      2,
    ),
  )
}

// Leg M killed (22 ADA back), leg S cancelled after the window end (3 ADA and
// 10 tUSD back): 198 ADA and 100 tUSD, a 2 ADA loss: the batcher fee the
// killed leg paid.
fn loss_close(
  st: VaultState,
  st_out: VaultState,
  lo: Int,
  hi: Int,
) -> Transaction {
  settle_tx(
    Cancel,
    st,
    [m_killed(), s_live()],
    198 * ada,
    100 * ada,
    st_out,
    lo,
    hi,
    2,
  )
}

test cancel_closes_books_with_loss() {
  run(
    Cancel,
    loss_close(
      open_books(),
      closed(open_books(), day, 2 * ada, 0, 1_301_000),
      700_000,
      701_000,
    ),
  )
}

test redteam_close_hides_loss() fail {
  run(
    Cancel,
    loss_close(
      open_books(),
      closed(open_books(), day, 0, 0, 1_301_000),
      700_000,
      701_000,
    ),
  )
}

test close_loss_reaching_budget_does_not_halt() {
  let st = VaultState { ..open_books(), period_end: day, period_loss: 18 * ada }
  run(
    Cancel,
    loss_close(st, closed(st, day, 20 * ada, 0, 1_301_000), 700_000, 701_000),
  )
}

test close_loss_over_budget_halts() {
  let st = VaultState { ..open_books(), period_end: day, period_loss: 19 * ada }
  run(
    Cancel,
    loss_close(st, closed(st, day, 21 * ada, day, 1_301_000), 700_000, 701_000),
  )
}

test redteam_close_loss_over_budget_without_halt() fail {
  let st = VaultState { ..open_books(), period_end: day, period_loss: 19 * ada }
  run(
    Cancel,
    loss_close(st, closed(st, day, 21 * ada, 0, 1_301_000), 700_000, 701_000),
  )
}

test close_period_rollover_resets_loss() {
  let st = VaultState { ..open_books(), period_end: day, period_loss: 19 * ada }
  let lo = day + 700_000
  run(
    Cancel,
    loss_close(
      st,
      closed(st, 2 * day, 2 * ada, 0, lo + 1_000 + 600_000),
      lo,
      lo + 1_000,
    ),
  )
}

test redteam_close_rollover_keeps_old_loss() fail {
  let st = VaultState { ..open_books(), period_end: day, period_loss: 19 * ada }
  let lo = day + 700_000
  run(
    Cancel,
    loss_close(
      st,
      closed(st, 2 * day, 21 * ada, 2 * day, lo + 1_000 + 600_000),
      lo,
      lo + 1_000,
    ),
  )
}

test close_in_earlier_period_charges_stored_period() {
  // The stored period ends later than the one holding t1: never a reset.
  let st = VaultState {
    ..open_books(),
    period_end: 2 * day,
    period_loss: 5 * ada,
  }
  run(
    Cancel,
    loss_close(st, closed(st, 2 * day, 7 * ada, 0, 1_301_000), 700_000, 701_000),
  )
}

test redteam_close_in_earlier_period_resets() fail {
  let st = VaultState {
    ..open_books(),
    period_end: 2 * day,
    period_loss: 5 * ada,
  }
  run(
    Cancel,
    loss_close(st, closed(st, day, 2 * ada, 0, 1_301_000), 700_000, 701_000),
  )
}

// --- Closing at the lower of two pool prices ---

// Leg M filled (2 ADA and 10 tUSD back), leg S cancelled whole (3 ADA and 10
// tUSD): 178 ADA and 110 tUSD against 200 and 100 at Open. At 0.51 tUSD per ADA
// the 10 tUSD gained are worth 19.6 ADA: a loss of 2.392157 ADA. At 0.255 they
// would be worth 39.2 ADA and hide it.
fn priced_close(
  open_price: Int,
  pools: List<Input>,
  period_loss: Int,
) -> Transaction {
  let st = VaultState {
    ..open_books(),
    window: Some(fixtures.window(200 * ada, 100 * ada, open_price, 10_000 * ada, 600_000)),
  }
  settle_tx(
    Cancel,
    st,
    [m_filled(), s_live()],
    178 * ada,
    110 * ada,
    closed(st, day, period_loss, 0, 1_301_000),
    700_000,
    701_000,
    2,
  )
    |> fixtures.with_pools(pools)
}

fn pushed_minswap_pool() -> Input {
  fixtures.minswap_pool_at(10_000 * ada, 2_550 * ada)
}

test close_at_close_price_when_open_was_pushed() {
  // The pool was pushed to 0.255 just before Open; the close reads 0.51.
  run(Cancel, priced_close(2_550 * ada, both_pools(), 2_392_157))
}

test redteam_close_at_pushed_open_price() fail {
  run(Cancel, priced_close(2_550 * ada, both_pools(), 0))
}

test close_at_open_price_when_close_is_pushed() {
  run(
    Cancel,
    priced_close(
      5_100 * ada,
      [pushed_minswap_pool(), fixtures.sundae_pool()],
      2_392_157,
    ),
  )
}

test redteam_close_at_pushed_close_price() fail {
  run(
    Cancel,
    priced_close(5_100 * ada, [pushed_minswap_pool(), fixtures.sundae_pool()], 0),
  )
}

fn both_pools() -> List<Input> {
  [fixtures.minswap_pool(), fixtures.sundae_pool()]
}

test close_reads_sundae_pool() {
  // Sundae at 0.41: +2.390243 ADA there, -2.392157 at 0.51.
  run(Cancel, priced_close(5_100 * ada, both_pools(), 2_392_157))
}

test redteam_close_with_sundae_pool_only() fail {
  run(Cancel, priced_close(5_100 * ada, [fixtures.sundae_pool()], 2_392_157))
}

test redteam_close_with_minswap_pool_only() fail {
  run(Cancel, priced_close(5_100 * ada, [fixtures.minswap_pool()], 2_392_157))
}

test redteam_close_without_pool() fail {
  run(Cancel, priced_close(5_100 * ada, [], 2_392_157))
}

// --- Every venue's pool values the close ---

/// The Sundae pool with its ADA side emptied: it cannot buy tUSD, yet its
/// Settings price still says 0.41 tUSD per ADA.
fn drained_sundae_pool() -> Input {
  let p = fixtures.sundae_pool()
  let reserves: Data = [(fixtures.ada(), 0), (fixtures.usd(), 2_000 * ada)]
  let d = builtin.constr_data(0, [reserves, builtin.i_data(0)])
  Input {
    ..p,
    output: Output {
      ..p.output,
      value: fixtures.pair_value(2 * ada, 2_000 * ada)
        |> assets.add(
            fixtures.sundae_pool_nft().policy,
            fixtures.sundae_pool_nft().name,
            1,
          ),
      datum: InlineDatum(d),
    },
  }
}

/// Window opened with the Sundae leg first, so Open recorded the Settings
/// price 41/100. Leg M filled (20 ADA and a 2 ADA fee for 10 tUSD), leg S
/// cancelled whole: 178 ADA and 110 tUSD against 200 and 100. At Minswap's
/// 0.51 that is a 2.392157 ADA loss; at 0.41 a gain. 19 ADA of the 20 ADA
/// budget is already spent.
fn venue_close(pools: List<Input>, period_loss: Int, halted: Int) -> Transaction {
  let st = VaultState {
    ..open_books(),
    period_end: day,
    period_loss: 19 * ada,
    window: Some(fixtures.window(200 * ada, 100 * ada, 41, 100, 600_000)),
  }
  settle_tx(
    Cancel,
    st,
    [m_filled(), s_live()],
    178 * ada,
    110 * ada,
    closed(st, day, period_loss, halted, 1_301_000),
    700_000,
    701_000,
    2,
  )
    |> fixtures.with_pools(pools)
}

test close_with_both_pools_halts() {
  run(Cancel, venue_close(both_pools(), 21_392_157, day))
}

test close_with_drained_sundae_pool_still_halts() {
  run(
    Cancel,
    venue_close([fixtures.minswap_pool(), drained_sundae_pool()], 21_392_157, day),
  )
}

test redteam_close_with_both_pools_hides_loss() fail {
  run(Cancel, venue_close(both_pools(), 19 * ada, 0))
}

test redteam_close_with_drained_sundae_pool_only_hides_loss() fail {
  // The closer leaves the Minswap pool out so only the Sundae price counts.
  run(Cancel, venue_close([drained_sundae_pool()], 19 * ada, 0))
}

test redteam_close_with_drained_sundae_pool_only() fail {
  run(Cancel, venue_close([drained_sundae_pool()], 21_392_157, day))
}

// --- Settings sanity ---

// The agent cancels one filled return while the other leg is still out.
fn cancel_one(s: VaultSettings) -> Transaction {
  vault_tx(
    s,
    173 * ada,
    90 * ada,
    open_books(),
    175 * ada,
    100 * ada,
    VaultState { ..open_books(), pending: 1 },
    1_000,
    2_000,
  )
    |> with_input(m_filled())
    |> with_mint(ord_name, -1)
    |> with_redeemer(Spend(state_ref), Cancel)
    |> signed_by(agent)
}

test cancel_that_does_not_close_ignores_bad_settings() {
  // Legs still come home while Settings wait for a repair.
  run(Cancel, cancel_one(VaultSettings { ..settings(), period_ms: 0 }))
}

test redteam_close_under_zero_period() fail {
  let s = VaultSettings { ..settings(), period_ms: 0 }
  let tx =
    loss_close(
      open_books(),
      closed(open_books(), day, 2 * ada, 0, 1_301_000),
      700_000,
      701_000,
    )
  run(Cancel, tx |> with_settings(s))
}

test redteam_open_with_band_of_100_percent() fail {
  // At 10 000 bps the band is [0, 2x]: leg M could sell at half the pool's
  // price.
  let s = VaultSettings { ..settings(), max_price_deviation_bps: 10_000 }
  let m =
    fixtures.minswap_datum(True, 20 * ada, 5_100_000, 2 * ada, Some((600_000, 0)))
  let sd = fixtures.sundae_datum(False, 5_100_000, 24_700_000, ada)
  run(
    Open,
    open_tx_with(
      s,
      state(200 * ada),
      [
        fixtures.minswap_leg(m, True, 20 * ada),
        fixtures.sundae_leg(sd, False, 5_100_000),
      ],
      good_window(),
      2,
    ),
  )
}

test open_with_band_of_10_percent() {
  let s = VaultSettings { ..settings(), max_price_deviation_bps: 1_000 }
  run(Open, honest_open() |> with_settings(s))
}

test redteam_open_with_one_leg_per_window() fail {
  let s = VaultSettings { ..settings(), max_legs_per_window: 1 }
  run(Open, honest_open() |> with_settings(s))
}

test redteam_open_with_zero_sundae_price() fail {
  run(Open, honest_open() |> with_settings(sundae_price_settings(0, 100)))
}

test redteam_open_with_zero_sundae_denominator() fail {
  run(Open, honest_open() |> with_settings(sundae_price_settings(41, 0)))
}

fn sundae_price_settings(num: Int, den: Int) -> VaultSettings {
  let s = settings()
  VaultSettings {
    ..s,
    venues: list.map(
      s.venues,
      fn(v) {
        when v.2nd is {
          Sundae { rule, swap_module, other_constraints, pool_nft, fee_bps, .. } ->
            Pair(
              v.1st,
              Sundae {
                rule,
                swap_module,
                other_constraints,
                pool_nft,
                price_num: num,
                price_den: den,
                fee_bps,
              },
            )
          _ -> v
        }
      },
    ),
  }
}

/// Replaces the Settings the transaction reads.
fn with_settings(tx: Transaction, s: VaultSettings) -> Transaction {
  expect [_, ..pools] = tx.reference_inputs
  Transaction { ..tx, reference_inputs: [fixtures.settings_input(s), ..pools] }
}

test merge_without_closing_needs_no_pool() {
  run(
    Merge,
    settle_tx(
      Merge,
      open_books(),
      [m_filled()],
      175 * ada,
      100 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    )
      |> fixtures.with_pools([]),
  )
}

test redteam_merge_sweeps_nothing() fail {
  // Anyone could otherwise spend and recreate the state every block and race
  // depositors out of their withdrawals.
  let tx = vault_tx(
    settings(),
    200 * ada,
    100 * ada,
    state(200 * ada),
    200 * ada,
    100 * ada,
    state(200 * ada),
    0,
    1,
  )
  run(Merge, tx)
}

test redteam_cancel_sweeps_nothing() fail {
  let tx = vault_tx(
    settings(),
    173 * ada,
    90 * ada,
    open_books(),
    173 * ada,
    90 * ada,
    open_books(),
    0,
    1,
  )
    |> signed_by(agent)
  run(Cancel, tx)
}

test redteam_settings_zero_period() fail {
  let s = VaultSettings { ..settings(), period_ms: 0 }
  let tx = vault_tx(
    s,
    1_000 * ada,
    500 * ada,
    state(1_000 * ada),
    2_000 * ada,
    1_000 * ada,
    state(2_000 * ada),
    1_000,
    2_000,
  )
    |> with_mint(share_name, 1_000 * ada)
  run(Deposit, tx)
}

test redteam_settings_negative_loss_budget() fail {
  let s = VaultSettings { ..settings(), max_loss_per_period: -1 }
  let tx = vault_tx(
    s,
    1_000 * ada,
    500 * ada,
    state(1_000 * ada),
    2_000 * ada,
    1_000 * ada,
    state(2_000 * ada),
    1_000,
    2_000,
  )
    |> with_mint(share_name, 1_000 * ada)
  run(Deposit, tx)
}

test cancel_by_agent_before_window_end() {
  run(
    Cancel,
    settle_tx(
      Cancel,
      open_books(),
      [m_live()],
      197 * ada,
      90 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    )
      |> signed_by(agent),
  )
}

test cancel_mint_by_state() {
  run_mint(
    ByState,
    settle_tx(
      Cancel,
      open_books(),
      [m_live()],
      197 * ada,
      90 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    )
      |> signed_by(agent),
  )
}

test redteam_cancel_by_stranger_before_window_end() fail {
  run(
    Cancel,
    settle_tx(
      Cancel,
      open_books(),
      [m_live()],
      197 * ada,
      90 * ada,
      VaultState { ..open_books(), pending: 1 },
      600_000,
      601_000,
      1,
    )
      |> signed_by(thief),
  )
}

test cancel_by_anyone_after_window_end() {
  run(
    Cancel,
    settle_tx(
      Cancel,
      open_books(),
      [m_live()],
      197 * ada,
      90 * ada,
      VaultState { ..open_books(), pending: 1 },
      600_001,
      601_000,
      1,
    ),
  )
}

test redteam_cancel_returns_less() fail {
  run(
    Cancel,
    settle_tx(
      Cancel,
      open_books(),
      [m_live()],
      197 * ada - 1,
      90 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    )
      |> signed_by(agent),
  )
}

test redteam_cancel_returns_less_token() fail {
  run(
    Cancel,
    settle_tx(
      Cancel,
      open_books(),
      [s_live()],
      176 * ada,
      100 * ada - 1,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    )
      |> signed_by(agent),
  )
}

test redteam_cancel_without_burning() fail {
  run(
    Cancel,
    settle_tx(
      Cancel,
      open_books(),
      [m_live()],
      197 * ada,
      90 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      0,
    )
      |> signed_by(agent),
  )
}

test cancel_by_agent_closes_books_early() {
  // Both legs back whole before the window end: result 0, books closed.
  run(
    Cancel,
    settle_tx(
      Cancel,
      open_books(),
      [m_live(), s_live()],
      200 * ada,
      100 * ada,
      closed(open_books(), day, 0, 0, 602_000),
      1_000,
      2_000,
      2,
    )
      |> signed_by(agent),
  )
}

// --- Returns, strays and the withdraw purpose ---

fn stray(value: Assets) -> Input {
  Input {
    output_reference: oref(60),
    output: Output {
      address: vault_address(),
      value,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn merge_stray_tx(a_out: Int) -> Transaction {
  vault_tx(
    settings(),
    100 * ada,
    50 * ada,
    state(100 * ada),
    a_out,
    50 * ada,
    state(100 * ada),
    1_000,
    2_000,
  )
    |> with_input(stray(assets.from_lovelace(5 * ada)))
    |> with_redeemer(Spend(state_ref), Merge)
}

fn spend_at(ref: OutputReference, tx: Transaction) -> Bool {
  vault.spend(
    settings_policy,
    settings_name,
    token_policy,
    token_name,
    seed,
    None,
    Merge,
    ref,
    tx,
  )
}

test merge_sweeps_stray() {
  run(Merge, merge_stray_tx(105 * ada))
}

test merge_must_keep_stray_value() fail {
  run(Merge, merge_stray_tx(104 * ada))
}

test redteam_merge_stray_while_closed_moves_state() fail {
  let tx = merge_stray_tx(105 * ada)
  expect [first, ..rest] = tx.outputs
  let d: Data = VaultState { ..state(100 * ada), trade_after: 9 }
  run(
    Merge,
    Transaction {
      ..tx,
      outputs: [Output { ..first, datum: InlineDatum(d) }, ..rest],
    },
  )
}

test stray_spend_under_merge() {
  spend_at(oref(60), merge_stray_tx(105 * ada))
}

test redteam_stray_spend_without_merge() fail {
  let tx = deposit_tx(10 * ada, 5 * ada, 10 * ada)
    |> with_input(stray(assets.from_lovelace(5 * ada)))
    |> with_redeemer(Spend(state_ref), Deposit)
  spend_at(oref(60), tx)
}

test return_spend_under_merge() {
  spend_at(
    oref(21),
    settle_tx(
      Merge,
      open_books(),
      [m_filled()],
      175 * ada,
      100 * ada,
      VaultState { ..open_books(), pending: 1 },
      1_000,
      2_000,
      1,
    ),
  )
}

test return_spend_under_cancel() {
  spend_at(
    oref(21),
    loss_close(
      open_books(),
      closed(open_books(), day, 2 * ada, 0, 1_301_000),
      700_000,
      701_000,
    ),
  )
}

test redteam_return_spend_under_arbitrage() fail {
  let tx = honest_arbitrage()
    |> with_input(m_filled())
    |> with_redeemer(Spend(state_ref), Arbitrage)
  spend_at(oref(21), tx)
}

fn run_withdraw(tx: Transaction) -> Bool {
  vault.withdraw(
    settings_policy,
    settings_name,
    token_policy,
    token_name,
    seed,
    Void,
    Script(vault_hash),
    tx,
  )
}

test withdraw_purpose_with_state_spent() {
  // A Sundae cancel: the zero withdrawal passes, the Cancel rules decide.
  run_withdraw(
    loss_close(
      open_books(),
      closed(open_books(), day, 2 * ada, 0, 1_301_000),
      700_000,
      701_000,
    ),
  )
}

test redteam_withdraw_purpose_without_state() fail {
  let tx = Transaction { ..transaction.placeholder, inputs: [s_live()] }
  run_withdraw(tx)
}

// --- Vectors for the off-chain encoders ---

test vector_return_datum_hash() {
  // The Minswap receiver datum hash of every leg: blake2b-256 of the return
  // datum `Constr 0 ["handoff"]`, as in the orders placed on preprod.
  crypto.blake2b_256(cbor.serialise(fixtures.return_datum())) == fixtures.return_datum_hash
}

test vector_minswap_leg_datum() {
  let d: Data = m_datum()
  and {
    cbor.serialise(d) == #"d8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd87a80ffd87b9f5820f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55adffd8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd87a80ffd87b9f5820f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55adffd8799f581cd6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b58201111111111111111111111111111111111111111111111111111111111111111ffd8799fd87a80d8799f1a01312d00ff1a00989680d87980ff1a001e8480d8799f9f1a000927c000ffffff",
    crypto.blake2b_256(cbor.serialise(d)) == #"afe3060d22e187b8a022b27a2dcdc1200fe40b0be4c712a50b13132b7cf5d9d0",
  }
}

test vector_sundae_leg_datum() {
  let d: Data = s_datum()
  cbor.serialise(d) == #"d8799fd87f9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd8799fd8799fd87a9f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd87a80ffd8799fd8799f4768616e646f6666ffffff1a000f42401a000f4240582000e9364343e08e20c13994e753b462def14bff956fd6b53245273ec5f8f0a8879f9f581ce6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989daed87b9f9f9fd8799f581cdddddddddddddddddddddddddddddddddddddddddddddddddddddddd4474555344ff1a00989680ffff9f9fd8799f4040ff1a016e3600ffffffff9f581cab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6d87980ffffd87980ff"
}

test vector_state_with_window() {
  let d: Data = open_books()
  cbor.serialise(d) == #"d8799f1a0bebc20002d8799fd8799f1a0bebc2001a05f5e1001b000000012ffbd3001b00000002540be4001a000927c0ffff0000000000ff"
}

test vector_settings_datum() {
  // The fixtures' Settings value, both venues included.
  let d: Data = VaultSettingsDatum { settings: settings() }
  crypto.blake2b_256(cbor.serialise(d)) == #"36c2bbcc13ec4c44771ec09126890bf9530de1bf4bcffe280af91dc281013208"
}

// --- State output hygiene ---

fn merge_stray_with_state_output(f: fn(Output) -> Output) -> Transaction {
  let tx = merge_stray_tx(105 * ada)
  expect [first, ..rest] = tx.outputs
  Transaction { ..tx, outputs: [f(first), ..rest] }
}

test redteam_state_moves_address() fail {
  run(
    Merge,
    merge_stray_with_state_output(
      fn(o) {
        Output { ..o, address: address.from_script(fixtures.rogue_venue_hash) }
      },
    ),
  )
}

test redteam_state_moves_stake_credential() fail {
  run(
    Merge,
    merge_stray_with_state_output(
      fn(o) {
        Output {
          ..o,
          address: address.with_delegation_key(vault_address(), thief),
        }
      },
    ),
  )
}

test redteam_state_with_reference_script() fail {
  run(
    Merge,
    merge_stray_with_state_output(
      fn(o) { Output { ..o, reference_script: Some(thief) } },
    ),
  )
}

test redteam_state_with_two_threads() fail {
  run(
    Merge,
    merge_stray_with_state_output(
      fn(o) {
        Output { ..o, value: assets.add(o.value, vault_hash, thread_name, 1) }
      },
    ),
  )
}

test redteam_state_datum_by_hash() fail {
  run(
    Merge,
    merge_stray_with_state_output(
      fn(o) {
        Output { ..o, datum: transaction.DatumHash(fixtures.return_datum_hash) }
      },
    ),
  )
}

test redteam_open_leg_with_reference_script() fail {
  let l = Output { ..s_leg(), reference_script: Some(thief) }
  run(Open, open_tx([m_leg(), l], good_window()))
}

test redteam_open_minswap_negative_fee() fail {
  // A negative fee would pass for profit in the paired-limit arithmetic.
  let m = fixtures.minswap_datum(
    True,
    20 * ada,
    10 * ada,
    -5 * ada,
    Some((600_000, -5 * ada)),
  )
  let s = fixtures.sundae_datum(False, 10 * ada, 21 * ada, ada)
  run(
    Open,
    open_tx(
      [
        fixtures.leg(
          fixtures.minswap_address(),
          {
            let d: Data = m
            d
          },
          22 * ada,
          0,
        ),
        fixtures.sundae_leg(s, False, 10 * ada),
      ],
      fixtures.window(200 * ada, 100 * ada, 20 * ada, 41 * ada, 600_000),
    ),
  )
}

test redteam_open_sundae_negative_budget() fail {
  let s = fixtures.sundae_datum(False, 10 * ada, 20 * ada, -3 * ada)
  run(
    Open,
    open_tx(
      [
        m_leg(),
        fixtures.leg(
          fixtures.sundae_address(),
          {
            let d: Data = s
            d
          },
          2 * ada,
          10 * ada,
        ),
      ],
      fixtures.window(200 * ada, 100 * ada, 20 * ada, 40 * ada, 600_000),
    ),
  )
}

// --- One test per guard not covered above ---

test redteam_deposit_mints_other_token() fail {
  // Minting the marker name instead of shares.
  let tx = vault_tx(
    settings(),
    100 * ada,
    50 * ada,
    state(100 * ada),
    110 * ada,
    55 * ada,
    state(110 * ada),
    1_000,
    2_000,
  )
    |> with_mint(ord_name, 10 * ada)
  run(Deposit, tx)
}

test redteam_deposit_burns_shares() fail {
  run(Deposit, deposit_tx(0, 0, -5 * ada))
}

test redteam_deposit_first_takes_token() fail {
  // Empty of shares but holding 5 tUSD: the first depositor may not take it.
  let tx = vault_tx(
    settings(),
    2 * ada,
    5 * ada,
    state(0),
    102 * ada,
    0,
    state(100 * ada),
    1_000,
    2_000,
  )
    |> with_mint(share_name, 100 * ada)
  run(Deposit, tx)
}

test redteam_deposit_rewrites_state() fail {
  let st_in = VaultState { ..state(100 * ada), period_loss: 5 * ada }
  let tx = vault_tx(
    settings(),
    100 * ada,
    50 * ada,
    st_in,
    110 * ada,
    55 * ada,
    VaultState { ..st_in, shares: 110 * ada, period_loss: 0 },
    1_000,
    2_000,
  )
    |> with_mint(share_name, 10 * ada)
  run(Deposit, tx)
}

test redteam_withdraw_burns_other_token() fail {
  let tx = vault_tx(
    settings(),
    100 * ada,
    50 * ada,
    state(100 * ada),
    90 * ada,
    45 * ada,
    state(90 * ada),
    1_000,
    2_000,
  )
    |> with_mint(ord_name, -10 * ada)
  run(Withdraw, tx)
}

test redteam_withdraw_mints_shares() fail {
  // A "withdrawal" of -10 shares paid in kind: shares minted outside Deposit.
  run(Withdraw, withdraw_tx(-10 * ada, -10 * ada, -5 * ada, False))
}

test redteam_withdraw_more_than_outstanding() fail {
  run(Withdraw, withdraw_tx(100 * ada + 1, 100 * ada, 50 * ada, False))
}

test redteam_withdraw_rewrites_state() fail {
  let tx = withdraw_tx(10 * ada, 10 * ada, 5 * ada, False)
  expect [first, ..rest] = tx.outputs
  let d: Data = VaultState {
    ..state(90 * ada),
    halted_until: 0,
    trade_after: 7,
  }
  run(
    Withdraw,
    Transaction {
      ..tx,
      outputs: [Output { ..first, datum: InlineDatum(d) }, ..rest],
    },
  )
}

test redteam_open_spends_marked_input() fail {
  run(Open, honest_open() |> with_input(m_filled()))
}

test redteam_open_lovelace_loses_token_gains() fail {
  // Paired-limit per asset: -1 ADA is not made good by +1 tUSD. With 23 ADA
  // (open_profit_in_token) the same legs pass.
  run(Open, paired(11 * ada, 22 * ada))
}

test redteam_open_skims_token() fail {
  let tx = honest_open()
  expect [first, ..rest] = tx.outputs
  let skimmed = Output {
    ..first,
    value: assets.add(first.value, token_policy, token_name, -1),
  }
  run(Open, Transaction { ..tx, outputs: [skimmed, ..rest] })
}

test redteam_open_wrong_price_numerator() fail {
  run(
    Open,
    open_tx(
      [m_leg(), s_leg()],
      fixtures.window(200 * ada, 100 * ada, 5_100 * ada - 1, 10_000 * ada, 600_000),
    ),
  )
}

test redteam_open_leg_short_of_token_offer() fail {
  let short = Output {
    ..s_leg(),
    value: assets.add(s_leg().value, token_policy, token_name, -1),
  }
  run(Open, open_tx([m_leg(), short], good_window()))
}

test redteam_open_minswap_negative_offer_priced() fail {
  // Offering -10 tUSD for 1 lovelace, with the window recorded to match.
  let m = fixtures.minswap_datum(
    False,
    -10 * ada,
    1,
    2 * ada,
    Some((600_000, 0)),
  )
  let leg = fixtures.leg(
    fixtures.minswap_address(),
    {
      let d: Data = m
      d
    },
    4 * ada,
    0,
  )
  run(
    Open,
    open_tx(
      [leg, s_leg()],
      fixtures.window(200 * ada, 100 * ada, 0, 24 * ada + 1, 600_000),
    ),
  )
}

test redteam_open_sundae_negative_offer_priced() fail {
  let s = fixtures.sundae_datum(True, -30 * ada, 1, ada)
  let leg = fixtures.leg(
    fixtures.sundae_address(),
    {
      let d: Data = s
      d
    },
    3 * ada,
    0,
  )
  run(
    Open,
    open_tx(
      [m_leg(), leg],
      fixtures.window(200 * ada, 100 * ada, 10 * ada + 1, -10 * ada, 600_000),
    ),
  )
}

fn three_wide() -> VaultSettings {
  VaultSettings { ..wide(settings()), max_legs_per_window: 4 }
}

test redteam_open_minswap_zero_minimum() fail {
  // Three legs that pass the paired-limit rule, one asking nothing back.
  let m1 = fixtures.minswap_datum(True, 20 * ada, 0, ada, Some((600_000, 0)))
  let legs = list.concat(three_legs(), [fixtures.minswap_leg(m1, True, 20 * ada)])
  run(Open, open_tx_with(three_wide(), state(200 * ada), legs, good_window(), 4))
}

test redteam_open_sundae_zero_minimum() fail {
  let s1 = fixtures.sundae_datum(False, 10 * ada, 0, ada)
  let legs = list.concat(three_legs(), [fixtures.sundae_leg(s1, False, 10 * ada)])
  run(Open, open_tx_with(three_wide(), state(200 * ada), legs, good_window(), 4))
}

test redteam_merge_more_ord_than_pending() fail {
  let st = VaultState { ..open_books(), pending: 1 }
  run(
    Merge,
    settle_tx(
      Merge,
      st,
      [m_filled(), s_filled()],
      201 * ada,
      100 * ada,
      VaultState { ..st, pending: -1 },
      1_000,
      2_000,
      2,
    ),
  )
}

test redteam_fees_spend_marked_input() fail {
  let st_in = state(100 * ada)
  let t = vault_logic.year_ms
  let st_out = VaultState { ..st_in, shares: 102 * ada, last_fee_time: t }
  run(ChargeFees, fee_tx(st_in, st_out, t, 2 * ada) |> with_input(m_filled()))
}

test redteam_fees_on_empty_vault() fail {
  let st_in = state(0)
  run(ChargeFees, fee_tx(st_in, VaultState { ..st_in, last_fee_time: 5 }, 5, 0))
}

test redteam_fees_clock_backwards() fail {
  // A charge dated before the last one.
  let st_in = VaultState { ..state(100 * ada), last_fee_time: 5_000 }
  let f = vault_logic.fee_shares(100 * ada, -4_000, 200)
  let st_out = VaultState {
    ..st_in,
    shares: 100 * ada + f,
    last_fee_time: 1_000,
  }
  run(ChargeFees, fee_tx(st_in, st_out, 1_000, f))
}

test redteam_fees_take_pool_value() fail {
  let st_in = state(100 * ada)
  let t = vault_logic.year_ms
  let tx =
    fee_tx(st_in, VaultState { ..st_in, shares: 102 * ada, last_fee_time: t }, t, 2 * ada)
  expect [first, ..rest] = tx.outputs
  let skimmed = Output { ..first, value: assets.add(first.value, "", "", -1) }
  run(ChargeFees, Transaction { ..tx, outputs: [skimmed, ..rest] })
}

test redteam_init_with_reference_script() fail {
  let tx = init_tx(True)
  expect [first] = tx.outputs
  run_mint(
    Init,
    Transaction {
      ..tx,
      outputs: [Output { ..first, reference_script: Some(thief) }],
    },
  )
}

test redteam_init_with_junk() fail {
  let tx = init_tx(True)
  expect [first] = tx.outputs
  run_mint(
    Init,
    Transaction {
      ..tx,
      outputs: [
        Output {
          ..first,
          value: assets.add(first.value, fixtures.junk_policy, "x", 1),
        },
      ],
    },
  )
}

// --- Earlier attacks, now refused ---

// Leg M1 fills at market: 1 ADA for at least 1 unit of tUSD, batcher fee 2.5
// ADA. Twenty legs M2 can never fill: 1 lovelace for at least 1 unit, each
// with a 2.5 ADA tip for whoever cancels it. Leg S never fills: 1 unit of tUSD
// for at least a million ADA. Under the legs' own mediant price the close
// recorded no loss.

fn drain_m1() -> Output {
  fixtures.minswap_leg(
    fixtures.minswap_datum(True, ada, 1, 2_500_000, Some((600_000, 0))),
    True,
    ada,
  )
}

fn drain_m2() -> Output {
  fixtures.minswap_leg(
    fixtures.minswap_datum(True, 1, 1, 2_500_000, Some((600_000, 2_500_000))),
    True,
    1,
  )
}

fn drain_s() -> Output {
  fixtures.sundae_leg(
    fixtures.sundae_datum(False, 1, 1_000_000_000_000, ada),
    False,
    1,
  )
}

test redteam_open_never_filling_legs() fail {
  let legs = [drain_m1(), ..list.concat(list.repeat(drain_m2(), 20), [drain_s()])]
  run(Open, open_tx_with(settings(), state(200 * ada), legs, good_window(), 22))
}

test redteam_open_ten_tip_legs() fail {
  let legs = [drain_m1(), ..list.concat(list.repeat(drain_m2(), 10), [drain_s()])]
  run(Open, open_tx_with(settings(), state(200 * ada), legs, good_window(), 12))
}

test redteam_open_never_filling_pair() fail {
  // The same trick with two legs: one fills, the other asks the impossible.
  run(Open, open_tx([drain_m1(), drain_s()], good_window()))
}

// The close of such a window, had it opened: the vault is 53.5 ADA down and
// 0.49 tUSD up. Valued at the pool price the loss is 52.539216 ADA, over the
// 20 ADA budget, so trading halts to the end of the period.
fn drain_close(period_loss: Int, halted_until: Int) -> Transaction {
  let st_in = VaultState {
    ..state(200 * ada),
    pending: 22,
    window: Some(good_window()),
  }
  let m1_ret = fixtures.return_input(oref(40), 2 * ada, 490_000)
  let m2_rets = list.indexed_map(
    list.repeat(0, 20),
    fn(i, _) { fixtures.return_input(oref(41 + i), 2_000_001, 0) },
  )
  let s_live = fixtures.leg_input(oref(70), drain_s())
  let a2 = 101_499_980 + 2 * ada + 20 * 2_000_001 + 3 * ada
  let u2 = 99_999_999 + 490_000 + 1
  let st_out = closed(st_in, day, period_loss, halted_until, 701_000 + 600_000)
  let tx = vault_tx(
    settings(),
    101_499_980,
    99_999_999,
    st_in,
    a2,
    u2,
    st_out,
    700_000,
    701_000,
  )
  list.foldl(
    [m1_ret, ..list.concat(m2_rets, [s_live])],
    tx,
    fn(i, t) { with_input(t, i) },
  )
    |> with_mint(ord_name, -22)
    |> with_redeemer(Spend(state_ref), Cancel)
}

test close_after_drain_halts() {
  run(Cancel, drain_close(52_539_216, day))
}

test redteam_close_after_drain_records_no_loss() fail {
  run(Cancel, drain_close(0, 0))
}

test redteam_state_datum_with_extra_field() fail {
  let tx = merge_stray_tx(105 * ada)
  expect [out, ..rest] = tx.outputs
  let raw: Data = state(100 * ada)
  let c = builtin.un_constr_data(raw)
  let bloated = builtin.constr_data(
    c.1st,
    list.concat(c.2nd, [builtin.b_data(#"deadbeef")]),
  )
  run(
    Merge,
    Transaction {
      ..tx,
      outputs: [Output { ..out, datum: InlineDatum(bloated) }, ..rest],
    },
  )
}
