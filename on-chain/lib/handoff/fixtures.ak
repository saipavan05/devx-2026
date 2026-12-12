//// Test fixtures: mock transactions for the vault and the order venue.
//// Used only by tests.

use aiken/builtin
use aiken/collection/list
use aiken/interval
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{Assets, ada_asset_name, ada_policy_id}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, ScriptPurpose,
  Transaction, placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/smart_wallet/withdrawal_scripts/recipient_datum_logic.{
  Anything, Constr, DataCheck, Equals,
}
use handoff/dex.{
  EODInlineDatum, Fixed, MinswapOrderDatum, MinswapPoolDatum, OAMSpendScript,
  SAOSpecificAmount, SundaeOrderDatum, SwapExactIn, minswap_pool_nft_name,
}
use handoff/types.{
  AssetClass, MinswapV2, OrderDatum, Sundae, VaultSettings, VaultSettingsDatum,
  VaultState, Window,
}
use handoff/vault_logic.{ord_name, thread_name}

pub const vault_hash =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const venue_hash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const rogue_venue_hash =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const token_policy =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

pub const token_name = "tUSD"

pub const junk_policy =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

pub const settings_policy =
  #"11111111111111111111111111111111111111111111111111111111"

pub const settings_name = "settings"

pub const agent = #"22222222222222222222222222222222222222222222222222222222"

pub const thief = #"33333333333333333333333333333333333333333333333333333333"

pub const treasury = #"44444444444444444444444444444444444444444444444444444444"

pub fn oref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

pub fn usd() -> AssetClass {
  AssetClass { policy: token_policy, name: token_name }
}

pub fn ada() -> AssetClass {
  AssetClass { policy: ada_policy_id, name: ada_asset_name }
}

pub fn pair_value(lovelace: Int, tusd: Int) -> Assets {
  assets.from_lovelace(lovelace) |> assets.add(token_policy, token_name, tusd)
}

pub fn order_datum(
  owner: Credential,
  ask_num: Int,
  ask_den: Int,
  bid_num: Int,
  bid_den: Int,
) -> OrderDatum {
  OrderDatum {
    owner,
    asset_a: ada(),
    asset_b: usd(),
    ask_num,
    ask_den,
    bid_num,
    bid_den,
    prev_input: None,
  }
}

pub fn venue_address() -> Address {
  address.from_script(venue_hash)
}

pub fn vault_address() -> Address {
  address.from_script(vault_hash)
}

pub fn key_address(key: ByteArray) -> Address {
  address.from_verification_key(key)
}

/// A fill: the order at `r` with `(ada_in, usd_in)` continues with
/// `(ada_out, usd_out)` under datum `d_out`.
pub fn order_fill_tx(
  r: OutputReference,
  d_in: OrderDatum,
  ada_in: Int,
  usd_in: Int,
  d_out: OrderDatum,
  ada_out: Int,
  usd_out: Int,
) -> Transaction {
  let d_in_data: Data = d_in
  let d_out_data: Data = d_out
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: r,
        output: Output {
          address: venue_address(),
          value: pair_value(ada_in, usd_in),
          datum: InlineDatum(d_in_data),
          reference_script: None,
        },
      },
    ],
    outputs: [
      Output {
        address: venue_address(),
        value: pair_value(ada_out, usd_out),
        datum: InlineDatum(d_out_data),
        reference_script: None,
      },
    ],
  }
}

pub fn add_junk_to_first_output(tx: Transaction) -> Transaction {
  expect [first, ..rest] = tx.outputs
  let junked = Output {
    ..first,
    value: assets.add(first.value, junk_policy, "x", 1),
  }
  Transaction { ..tx, outputs: [junked, ..rest] }
}

pub fn with_vault_input(tx: Transaction) -> Transaction {
  let input = Input {
    output_reference: oref(50),
    output: Output {
      address: vault_address(),
      value: assets.from_lovelace(2_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
  Transaction { ..tx, inputs: list.concat(tx.inputs, [input]) }
}

pub fn signed_by(tx: Transaction, key: ByteArray) -> Transaction {
  Transaction { ..tx, extra_signatories: [key, ..tx.extra_signatories] }
}

// ------------------------------- vault ----------------------------------------

pub const ada_unit = 1_000_000

pub const minswap_hash =
  #"f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1"

pub const sundae_hash =
  #"f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2"

pub const swap_module =
  #"e6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989dae"

pub const fairness_module =
  #"ab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6"

pub const sundae_config =
  #"00e9364343e08e20c13994e753b462def14bff956fd6b53245273ec5f8f0a887"

/// Inline datum every return carries; its blake2b-256 hash goes into the
/// Minswap receiver datum fields.
pub fn return_datum() -> Data {
  let d: Data = Constr0("handoff")
  d
}

type Constr0 {
  Constr0(ByteArray)
}

pub const return_datum_hash =
  #"f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55ad"

pub fn lp_asset() -> AssetClass {
  AssetClass {
    policy: #"d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
    name: #"1111111111111111111111111111111111111111111111111111111111111111",
  }
}

pub fn minswap_address() -> Address {
  address.from_script(minswap_hash)
}

pub fn sundae_address() -> Address {
  address.from_script(sundae_hash)
}

pub fn sundae_owner(hash: ByteArray) -> Data {
  builtin.constr_data(6, [builtin.b_data(hash)])
}

pub fn fairness() -> List<(ByteArray, Data)> {
  let unit: Data = Void
  [(fairness_module, unit)]
}

/// The operator's rule for Minswap legs: canceller, both receivers and both
/// receiver datums pinned to the vault; `SwapExactIn` with a specific amount
/// and an expiry.
pub fn minswap_rule() -> DataCheck {
  let canceller: Data = OAMSpendScript(vault_hash)
  let receiver: Data = vault_address()
  let receiver_datum: Data = EODInlineDatum(return_datum_hash)
  let lp: Data = lp_asset()
  Constr {
    index: 0,
    fields: [
      Equals(canceller),
      Equals(receiver),
      Equals(receiver_datum),
      Equals(receiver),
      Equals(receiver_datum),
      Equals(lp),
      Constr {
        index: 0,
        fields: [
          Anything,
          Constr { index: 0, fields: [Anything] },
          Anything,
          Anything,
        ],
      },
      Anything,
      Constr { index: 0, fields: [Anything] },
    ],
  }
}

pub fn sundae_destination() -> Data {
  let datum: Data = Some(return_datum())
  let d: Data = Fixed { address: vault_address(), datum }
  d
}

/// The operator's rule for Sundae legs: owner and destination pinned to the
/// vault, config and extension fixed.
pub fn sundae_rule() -> DataCheck {
  let config: Data = sundae_config
  let extension: Data = Void
  Constr {
    index: 0,
    fields: [
      Equals(sundae_owner(vault_hash)),
      Equals(sundae_destination()),
      Anything,
      Anything,
      Equals(config),
      Anything,
      Equals(extension),
    ],
  }
}

// Pools the legs are priced against. Minswap: 10 000 ADA and 5 100 tUSD at
// 0.3 %, spot 0.51 tUSD per ADA. Sundae: constant sum at 0.41 tUSD per ADA,
// 0.5 %, 1 000 of each in reserve.

pub const minswap_pool_ref = oref(91)

pub const sundae_pool_ref = oref(92)

pub const sundae_price_num = 41

pub const sundae_price_den = 100

pub fn sundae_pool_nft() -> AssetClass {
  AssetClass {
    policy: #"f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3",
    name: "pool",
  }
}

pub fn minswap_pool_at(lovelace: Int, tusd: Int) -> Input {
  let d: Data = MinswapPoolDatum {
    pool_batching_stake_credential: Void,
    asset_a: ada(),
    asset_b: usd(),
    total_liquidity: 1_000 * ada_unit,
    reserve_a: lovelace,
    reserve_b: tusd,
    base_fee_a_numerator: 30,
    base_fee_b_numerator: 30,
    fee_sharing_numerator_opt: Void,
    allow_dynamic_fee: Void,
  }
  Input {
    output_reference: minswap_pool_ref,
    output: Output {
      address: address.from_script(rogue_venue_hash),
      value: pair_value(lovelace + 4_500_000, tusd)
        |> assets.add(lp_asset().policy, minswap_pool_nft_name, 1),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

pub fn minswap_pool() -> Input {
  minswap_pool_at(10_000 * ada_unit, 5_100 * ada_unit)
}

pub fn sundae_pool() -> Input {
  let reserves: Data = [(ada(), 1_000 * ada_unit), (usd(), 1_000 * ada_unit)]
  let d = builtin.constr_data(0, [reserves, builtin.i_data(0)])
  Input {
    output_reference: sundae_pool_ref,
    output: Output {
      address: address.from_script(rogue_venue_hash),
      value: pair_value(1_005 * ada_unit, 1_000 * ada_unit)
        |> assets.add(sundae_pool_nft().policy, sundae_pool_nft().name, 1),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

/// Replaces the transaction's pools with `pools`.
pub fn with_pools(tx: Transaction, pools: List<Input>) -> Transaction {
  expect [settings_ref, ..] = tx.reference_inputs
  Transaction { ..tx, reference_inputs: [settings_ref, ..pools] }
}

pub fn settings() -> VaultSettings {
  VaultSettings {
    paused: False,
    agent,
    venues: [
      Pair(
        Script(minswap_hash),
        MinswapV2 { rule: minswap_rule(), lp_asset: lp_asset() },
      ),
      Pair(
        Script(sundae_hash),
        Sundae {
          rule: sundae_rule(),
          swap_module,
          other_constraints: fairness(),
          pool_nft: sundae_pool_nft(),
          price_num: sundae_price_num,
          price_den: sundae_price_den,
          fee_bps: 50,
        },
      ),
    ],
    allowed_assets: [Pair(token_policy, [token_name])],
    min_profit_lovelace: ada_unit,
    min_profit_token: ada_unit,
    max_leg_lovelace: 100 * ada_unit,
    max_leg_token: 100 * ada_unit,
    max_batcher_fee: 2_500_000,
    max_price_deviation_bps: 300,
    max_legs_per_window: 2,
    max_window_ms: 600_000,
    withdraw_window_ms: 600_000,
    period_ms: 86_400_000,
    max_loss_per_period: 20 * ada_unit,
    deposit_cap: 10_000 * ada_unit,
    min_deposit_lovelace: 1_000 * ada_unit,
    mgmt_fee_bps: 200,
    fee_recipient: key_address(treasury),
  }
}

pub fn settings_input(s: VaultSettings) -> Input {
  let current: Data = VaultSettingsDatum { settings: s }
  Input {
    output_reference: oref(90),
    output: Output {
      address: address.from_script(settings_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(settings_policy, settings_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

pub fn state(shares: Int) -> VaultState {
  VaultState {
    shares,
    pending: 0,
    window: None,
    period_end: 0,
    period_loss: 0,
    halted_until: 0,
    trade_after: 0,
    last_fee_time: 0,
  }
}

pub fn state_value(lovelace: Int, tusd: Int) -> Assets {
  pair_value(lovelace, tusd) |> assets.add(vault_hash, thread_name, 1)
}

pub const state_ref = oref(0)

pub fn state_utxo(lovelace: Int, tusd: Int, st: VaultState) -> Output {
  let d: Data = st
  Output {
    address: vault_address(),
    value: state_value(lovelace, tusd),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

/// A transaction spending the state UTxO `(a, u, st_in)` into
/// `(a2, u2, st_out)`, reading `s` as Settings, valid in `[lo, hi]`.
pub fn vault_tx(
  s: VaultSettings,
  a: Int,
  u: Int,
  st_in: VaultState,
  a2: Int,
  u2: Int,
  st_out: VaultState,
  lo: Int,
  hi: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: state_ref, output: state_utxo(a, u, st_in) },
    ],
    reference_inputs: [settings_input(s), minswap_pool(), sundae_pool()],
    outputs: [state_utxo(a2, u2, st_out)],
    validity_range: interval.between(lo, hi),
    fee: 200_000,
  }
}

pub fn with_mint(tx: Transaction, name: ByteArray, qty: Int) -> Transaction {
  Transaction {
    ..tx,
    mint: assets.merge(tx.mint, assets.from_asset(vault_hash, name, qty)),
  }
}

pub fn with_output(tx: Transaction, out: Output) -> Transaction {
  Transaction { ..tx, outputs: list.concat(tx.outputs, [out]) }
}

pub fn with_input(tx: Transaction, input: Input) -> Transaction {
  Transaction { ..tx, inputs: list.concat(tx.inputs, [input]) }
}

pub fn with_fee(tx: Transaction, fee: Int) -> Transaction {
  Transaction { ..tx, fee }
}

pub fn with_validity(tx: Transaction, lo: Int, hi: Int) -> Transaction {
  Transaction { ..tx, validity_range: interval.between(lo, hi) }
}

pub fn vault_owner() -> Credential {
  Script(vault_hash)
}

pub fn thief_owner() -> Credential {
  VerificationKey(thief)
}

pub fn paused_settings() -> VaultSettings {
  VaultSettings { ..settings(), paused: True }
}

pub fn settings_with_cap(cap: Int) -> VaultSettings {
  VaultSettings { ..settings(), deposit_cap: cap }
}

pub fn settings_without_assets() -> VaultSettings {
  VaultSettings { ..settings(), allowed_assets: [] }
}

pub fn with_redeemer(
  tx: Transaction,
  purpose: ScriptPurpose,
  redeemer: Data,
) -> Transaction {
  Transaction { ..tx, redeemers: [Pair(purpose, redeemer), ..tx.redeemers] }
}

// ------------------------------ F2 legs ---------------------------------------

/// A Minswap V2 `SwapExactIn` datum with the vault as canceller and receiver.
/// `ada_in` is the direction (ADA to tUSD).
pub fn minswap_datum(
  ada_in: Bool,
  amount: Int,
  minimum: Int,
  batcher_fee: Int,
  expiry: Option<(Int, Int)>,
) -> MinswapOrderDatum {
  MinswapOrderDatum {
    canceller: OAMSpendScript(vault_hash),
    refund_receiver: vault_address(),
    refund_receiver_datum: EODInlineDatum(return_datum_hash),
    success_receiver: vault_address(),
    success_receiver_datum: EODInlineDatum(return_datum_hash),
    lp_asset: lp_asset(),
    step: SwapExactIn {
      a_to_b_direction: ada_in,
      swap_amount_option: SAOSpecificAmount(amount),
      minimum_receive: minimum,
      killable: False,
    },
    max_batcher_fee: batcher_fee,
    expiry_setting_opt: expiry,
  }
}

/// A SundaeSwap swap datum with the vault as owner and destination.
pub fn sundae_datum(
  ada_in: Bool,
  amount: Int,
  minimum: Int,
  budget: Int,
) -> SundaeOrderDatum {
  let (offer, receive) = if ada_in {
    (ada(), usd())
  } else {
    (usd(), ada())
  }
  let swap: Data = builtin.constr_data(
    2,
    {
      let o: Data = [(offer, amount)]
      let r: Data = [(receive, minimum)]
      [o, r]
    },
  )
  let destination_datum: Data = Some(return_datum())
  let config: Data = sundae_config
  SundaeOrderDatum {
    owner: sundae_owner(vault_hash),
    destination: Fixed { address: vault_address(), datum: destination_datum },
    budget,
    max_per_execution: budget,
    config,
    constraints: [(swap_module, swap), ..fairness()],
    extension: Void,
  }
}

/// An order output at `addr` holding `(lovelace, tusd)` and one ORD.
pub fn leg(addr: Address, datum: Data, lovelace: Int, tusd: Int) -> Output {
  Output {
    address: addr,
    value: pair_value(lovelace, tusd) |> assets.add(vault_hash, ord_name, 1),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

/// A Minswap leg funded as the SDK does: offer, batcher fee and a 2 ADA
/// deposit that comes back with the return.
pub fn minswap_leg(d: MinswapOrderDatum, ada_in: Bool, amount: Int) -> Output {
  let fee = d.max_batcher_fee
  let datum: Data = d
  if ada_in {
    leg(minswap_address(), datum, amount + fee + 2 * ada_unit, 0)
  } else {
    leg(minswap_address(), datum, fee + 2 * ada_unit, amount)
  }
}

pub fn sundae_leg(d: SundaeOrderDatum, ada_in: Bool, amount: Int) -> Output {
  let datum: Data = d
  if ada_in {
    leg(sundae_address(), datum, amount + d.budget + 2 * ada_unit, 0)
  } else {
    leg(sundae_address(), datum, d.budget + 2 * ada_unit, amount)
  }
}

/// A return (fill or refund) at the vault address carrying one ORD.
pub fn return_input(ref: OutputReference, lovelace: Int, tusd: Int) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: vault_address(),
      value: pair_value(lovelace, tusd) |> assets.add(vault_hash, ord_name, 1),
      datum: InlineDatum(return_datum()),
      reference_script: None,
    },
  }
}

/// A live leg being spent.
pub fn leg_input(ref: OutputReference, out: Output) -> Input {
  Input { output_reference: ref, output: out }
}

pub fn window(
  start_lovelace: Int,
  start_token: Int,
  price_num: Int,
  price_den: Int,
  window_end: Int,
) -> Window {
  Window { start_lovelace, start_token, price_num, price_den, window_end }
}

// ------------------------------ F1 orders -------------------------------------

/// An outside trader's order on `order_book`, before a fill.
pub fn book_order_input(
  ref: OutputReference,
  d: OrderDatum,
  lovelace: Int,
  tusd: Int,
) -> Input {
  let datum: Data = d
  Input {
    output_reference: ref,
    output: Output {
      address: venue_address(),
      value: pair_value(lovelace, tusd),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

/// The continuation of the order at `ref` after a fill.
pub fn book_order_continuation(
  ref: OutputReference,
  d: OrderDatum,
  lovelace: Int,
  tusd: Int,
) -> Output {
  let datum: Data = OrderDatum { ..d, prev_input: Some(ref) }
  Output {
    address: venue_address(),
    value: pair_value(lovelace, tusd),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}
