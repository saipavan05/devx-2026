//// Read-only adapters for DEX order datums and pools: Minswap V2 and
//// SundaeSwap (the "v4" order format observed on preprod). Each turns a leg's
//// datum into the numbers the vault checks, and refuses (fails) any datum it
//// does not accept. A venue's pool, read as a reference input, prices a leg.
//// See spec/vault.md, "Venue adapters".

use aiken/builtin
use aiken/cbor
use aiken/collection/list
use aiken/math
use cardano/address.{Address, Script}
use cardano/assets.{PolicyId, ada_asset_name, ada_policy_id}
use cardano/transaction.{InlineDatum, Input}
use contracts_library/smart_wallet/withdrawal_scripts/recipient_datum_logic.{
  Anything,
}
use handoff/types.{AssetClass, MinswapV2, Sundae, Venue}

/// What one leg offers, its minimum receive, the most its batcher can take in
/// lovelace, and its expiry. Exactly one of the offers and one of the receives
/// is positive; the others are zero.
pub type LegTerms {
  offer_lovelace: Int,
  offer_token: Int,
  receive_lovelace: Int,
  receive_token: Int,
  fee: Int,
  expiry: Option<Int>,
}

// --- Minswap V2 (minswap-dex-v2 lib/amm_dex_v2/types.ak) ---

pub type MinswapAuth {
  OAMSignature { pub_key_hash: ByteArray }
  OAMSpendScript { script_hash: ByteArray }
  OAMWithdrawScript { script_hash: ByteArray }
  OAMMintScript { script_hash: ByteArray }
}

pub type ExtraOrderDatum {
  EODNoDatum
  EODDatumHash { hash: ByteArray }
  EODInlineDatum { hash: ByteArray }
}

pub type SwapAmountOption {
  SAOSpecificAmount { swap_amount: Int }
  SAOAll { deducted_amount: Int }
}

/// Only `SwapExactIn`, the first `OrderStep` constructor; any other step fails
/// to decode.
pub type MinswapStep {
  SwapExactIn {
    a_to_b_direction: Bool,
    swap_amount_option: SwapAmountOption,
    minimum_receive: Int,
    killable: Bool,
  }
}

pub type MinswapOrderDatum {
  canceller: MinswapAuth,
  refund_receiver: Address,
  refund_receiver_datum: ExtraOrderDatum,
  success_receiver: Address,
  success_receiver_datum: ExtraOrderDatum,
  lp_asset: AssetClass,
  step: MinswapStep,
  max_batcher_fee: Int,
  /// `(expiry, max tip for cancelling after expiry)`.
  expiry_setting_opt: Option<(Int, Int)>,
}

// --- SundaeSwap order datum, as observed on preprod ---

pub type SundaeDestination {
  Fixed { address: Address, datum: Data }
}

pub type SundaeOrderDatum {
  owner: Data,
  destination: SundaeDestination,
  budget: Int,
  max_per_execution: Int,
  config: Data,
  constraints: List<(ByteArray, Data)>,
  extension: Data,
}

/// Index of the swap variant in the swap module's parameters:
/// `Constr 2 [[(offer asset, amount)], [(receive asset, minimum)]]`.
const sundae_swap_index = 2

/// Index of `Script { script_hash }` in Sundae's `MultisigScript`, satisfied by
/// a withdrawal from that script's credential.
const sundae_script_owner_index = 6

fn ada() -> AssetClass {
  AssetClass { policy: ada_policy_id, name: ada_asset_name }
}

/// The terms of a leg at `venue`, whose datum is `data`, for the vault
/// `vault_hash` trading tUSD `token`. Fails unless the order pays its
/// receivers at the vault and only the vault can cancel it.
pub fn leg_terms(
  venue: Venue,
  data: Data,
  vault_hash: PolicyId,
  token: AssetClass,
) -> LegTerms {
  when venue is {
    MinswapV2 { lp_asset, .. } -> minswap_terms(lp_asset, data, vault_hash)
    Sundae { swap_module, other_constraints, .. } ->
      sundae_terms(swap_module, other_constraints, data, vault_hash, token)
  }
}

/// Minswap sorts a pool's pair, so ADA (empty policy) is always asset A:
/// `a_to_b_direction` means ADA in, tUSD out.
pub fn minswap_terms(
  lp_asset: AssetClass,
  data: Data,
  vault_hash: PolicyId,
) -> LegTerms {
  expect d: MinswapOrderDatum = data
  let SwapExactIn { a_to_b_direction, swap_amount_option, minimum_receive, .. }
    = d.step
  expect SAOSpecificAmount { swap_amount: amount } = swap_amount_option
  expect Some((expiry, tip)) = d.expiry_setting_opt
  let vault = address.from_script(vault_hash)
  expect and {
      d.canceller == OAMSpendScript(vault_hash),
      d.success_receiver == vault,
      d.refund_receiver == vault,
      d.lp_asset == lp_asset,
      amount > 0,
      minimum_receive > 0,
      // The agent cancels expired legs itself; nobody is paid to.
      tip == 0,
    }
  let fee = d.max_batcher_fee
  expect fee >= 0
  if a_to_b_direction {
    LegTerms {
      offer_lovelace: amount,
      offer_token: 0,
      receive_lovelace: 0,
      receive_token: minimum_receive,
      fee,
      expiry: Some(expiry),
    }
  } else {
    LegTerms {
      offer_lovelace: 0,
      offer_token: amount,
      receive_lovelace: minimum_receive,
      receive_token: 0,
      fee,
      expiry: Some(expiry),
    }
  }
}

/// Sundae orders carry no expiry; the window is enforced through `Cancel`.
pub fn sundae_terms(
  swap_module: ByteArray,
  other_constraints: List<(ByteArray, Data)>,
  data: Data,
  vault_hash: PolicyId,
  token: AssetClass,
) -> LegTerms {
  expect d: SundaeOrderDatum = data
  let Fixed { address: dest, .. } = d.destination
  expect [(module, params), ..rest] = d.constraints
  let swap = builtin.un_constr_data(params)
  expect [offer_data, receive_data] = swap.2nd
  expect [(offer_asset, offer)]: List<(AssetClass, Int)> = offer_data
  expect [(receive_asset, minimum)]: List<(AssetClass, Int)> = receive_data
  expect and {
      d.owner == builtin.constr_data(
        sundae_script_owner_index,
        [builtin.b_data(vault_hash)],
      ),
      dest == address.from_script(vault_hash),
      module == swap_module,
      rest == other_constraints,
      swap.1st == sundae_swap_index,
      offer > 0,
      minimum > 0,
    }
  let fee = math.max(d.budget, d.max_per_execution)
  expect fee >= 0
  if offer_asset == ada() && receive_asset == token {
    LegTerms {
      offer_lovelace: offer,
      offer_token: 0,
      receive_lovelace: 0,
      receive_token: minimum,
      fee,
      expiry: None,
    }
  } else if offer_asset == token && receive_asset == ada() {
    LegTerms {
      offer_lovelace: 0,
      offer_token: offer,
      receive_lovelace: minimum,
      receive_token: 0,
      fee,
      expiry: None,
    }
  } else {
    fail
  }
}

// --- Pools ---

/// A venue's ADA/tUSD pool, read from its UTxO. Fees are per 10 000.
pub type Pool {
  /// Minswap V2: `fee_ada_in` applies when ADA goes in.
  ConstantProduct {
    lovelace: Int,
    token: Int,
    fee_ada_in: Int,
    fee_token_in: Int,
  }
  /// SundaeSwap constant sum at `price_num / price_den` tUSD per lovelace.
  ConstantSum {
    lovelace: Int,
    token: Int,
    price_num: Int,
    price_den: Int,
    fee_bps: Int,
  }
}

/// Minswap V2 `PoolDatum` (minswap-dex-v2 lib/amm_dex_v2/types.ak).
pub type MinswapPoolDatum {
  pool_batching_stake_credential: Data,
  asset_a: AssetClass,
  asset_b: AssetClass,
  total_liquidity: Int,
  reserve_a: Int,
  reserve_b: Int,
  base_fee_a_numerator: Int,
  base_fee_b_numerator: Int,
  fee_sharing_numerator_opt: Data,
  allow_dynamic_fee: Data,
}

/// The Minswap V2 pool NFT; one sits in every pool of a deployment.
pub const minswap_pool_nft_name = "MSP"

fn quantity(input: Input, asset: AssetClass) -> Int {
  assets.quantity_of(input.output.value, asset.policy, asset.name)
}

/// The venue's ADA/tUSD pool among `refs`, if one is there.
pub fn find_pool(venue: Venue, refs: List<Input>, token: AssetClass) -> Option<Pool> {
  when venue is {
    MinswapV2 { lp_asset, .. } -> {
      let nft = AssetClass { policy: lp_asset.policy, name: minswap_pool_nft_name }
      list.find_map(
        refs,
        fn(i) {
          if quantity(i, nft) == 1 {
            expect InlineDatum(raw) = i.output.datum
            expect d: MinswapPoolDatum = raw
            if d.asset_a == ada() && d.asset_b == token {
              Some(
                ConstantProduct {
                  lovelace: d.reserve_a,
                  token: d.reserve_b,
                  fee_ada_in: d.base_fee_a_numerator,
                  fee_token_in: d.base_fee_b_numerator,
                },
              )
            } else {
              None
            }
          } else {
            None
          }
        },
      )
    }
    Sundae { pool_nft, price_num, price_den, fee_bps, .. } ->
      list.find_map(
        refs,
        fn(i) {
          if quantity(i, pool_nft) == 1 {
            // Datum field 0 lists the pool's reserves.
            expect InlineDatum(raw) = i.output.datum
            expect [reserves_data, ..] = builtin.un_constr_data(raw).2nd
            expect reserves: List<(AssetClass, Int)> = reserves_data
            expect Some((_, lovelace)) =
              list.find(reserves, fn(r) { r.1st == ada() })
            expect Some((_, tokens)) =
              list.find(reserves, fn(r) { r.1st == token })
            Some(
              ConstantSum {
                lovelace,
                token: tokens,
                price_num,
                price_den,
                fee_bps,
              },
            )
          } else {
            None
          }
        },
      )
  }
}

/// What the pool pays for `amount` of ADA (`ada_in`) or of tUSD, after its
/// fee.
pub fn pool_out(pool: Pool, ada_in: Bool, amount: Int) -> Int {
  when pool is {
    ConstantProduct { lovelace, token, fee_ada_in, fee_token_in } -> {
      let (r_in, r_out, fee) =
        if ada_in {
          (lovelace, token, fee_ada_in)
        } else {
          (token, lovelace, fee_token_in)
        }
      let in_with_fee = ( 10_000 - fee ) * amount
      in_with_fee * r_out / ( 10_000 * r_in + in_with_fee )
    }
    ConstantSum { lovelace, token, price_num, price_den, fee_bps } -> {
      let out =
        if ada_in {
          amount * price_num * ( 10_000 - fee_bps ) / ( price_den * 10_000 )
        } else {
          amount * price_den * ( 10_000 - fee_bps ) / ( price_num * 10_000 )
        }
      math.min(
        out,
        if ada_in {
          token
        } else {
          lovelace
        },
      )
    }
  }
}

/// The pool's spot price, tUSD per lovelace, as `(num, den)`.
pub fn pool_price(pool: Pool) -> (Int, Int) {
  when pool is {
    ConstantProduct { lovelace, token, .. } -> (token, lovelace)
    ConstantSum { price_num, price_den, .. } -> (price_num, price_den)
  }
}

// --------------------------------- TESTS --------------------------------------

// Order datums read from preprod: a Minswap order and a Sundae order placed
// with a test script as receiver, and a third-party Sundae order.

const minswap_probe =
  #"d8799fd8799f581c83bdce015c615def14de3eda2e8dd26ecc08bc398c1a7dcd309d29baffd8799fd87a9f581c9530d3713ad97818d66797b3fc70ae28901a72a829ad3129c3df34caffd87a80ffd87b9f5820f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55adffd8799fd87a9f581c9530d3713ad97818d66797b3fc70ae28901a72a829ad3129c3df34caffd87a80ffd87b9f5820f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55adffd8799f581cd6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b58206c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200ffd8799fd87a80d8799f1a004c4b40ff1a1898ff16d87980ff1a001e8480d8799f9f1b000001a263a9b0f81a000493e0ffffff"

const sundae_probe =
  #"d8799fd8799f581c5c0d656785dd28fa60161cc8d4068bd1db1d9b5e255d3f27b75017d6ffd8799fd8799fd87a9f581c5bd3f7465146b6840e1c1c4afbcc0a726a6395da41194b6b5809821dffd87a80ffd8799fd8799f4768616e646f6666ffffff1a002dc6c01a00138800582000e9364343e08e20c13994e753b462def14bff956fd6b53245273ec5f8f0a8879f9f581ce6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989daed87b9f9f9fd8799f4040ff1a004c4b40ffff9f9fd8799f581c09169bb6f5ff5b246d65d65935b2222cc53b5e677d7ed22771878972444d494e54ff1a0014f725ffffffff9f581cab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6d87980ffffd87980ff"

const sundae_third_party =
  #"d8799fd8799f581c43a8b2e0bbebdbce1d9fd8ea54ca1640f2bf98d8bc129d25c5fef2fbffd8799fd8799fd8799f581c43a8b2e0bbebdbce1d9fd8ea54ca1640f2bf98d8bc129d25c5fef2fbffd87a80ffd87a80ff1a001388001a00138800582000e9364343e08e20c13994e753b462def14bff956fd6b53245273ec5f8f0a8879f9f581ce6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989daed87b9f9f9fd8799f4040ff1a0011b2d8ffff9f9fd8799f581ca7a054cbb875e4882f1f3248a078643e66f3d00271c0a74f4d85b47758200014df10d69b646d94df92f3053553b2607101951593739b6ef114211933fdc8ff01ffffffff9f581cab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6d87980ffffd87980ff"

/// The probe's receiver script, standing in for the vault.
const probe_minswap_receiver =
  #"9530d3713ad97818d66797b3fc70ae28901a72a829ad3129c3df34ca"

const probe_sundae_destination =
  #"5bd3f7465146b6840e1c1c4afbcc0a726a6395da41194b6b5809821d"

const sundae_swap_module =
  #"e6d77b2d7cca04e2c9b8af99ed0a798cbd69e702fa1c2d8fde989dae"

const sundae_fairness_module =
  #"ab835b719a82f620d5517b7fe846b4db1c8caadd024befe63efce5b6"

fn decode(bytes: ByteArray) -> Data {
  expect Some(data) = cbor.deserialise(bytes)
  data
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

fn probe_lp() -> AssetClass {
  AssetClass {
    policy: #"d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
    name: #"6c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200",
  }
}

fn mint_token() -> AssetClass {
  AssetClass {
    policy: #"09169bb6f5ff5b246d65d65935b2222cc53b5e677d7ed22771878972",
    name: "MINT",
  }
}

fn fairness() -> List<(ByteArray, Data)> {
  let unit: Data = Void
  [(sundae_fairness_module, unit)]
}

test minswap_probe_decodes() {
  expect d: MinswapOrderDatum = decode(minswap_probe)
  and {
    d.canceller == OAMSignature(
      #"83bdce015c615def14de3eda2e8dd26ecc08bc398c1a7dcd309d29ba",
    ),
    d.success_receiver.payment_credential == Script(probe_minswap_receiver),
    d.success_receiver_datum == EODInlineDatum(
      #"f703874219e723efa1c44dc5d137d9a5e0f9a68de90c94d9b7164b5c58bf55ad",
    ),
    d.lp_asset == probe_lp(),
    d.step == SwapExactIn {
      a_to_b_direction: True,
      swap_amount_option: SAOSpecificAmount(5_000_000),
      minimum_receive: 412_679_958,
      killable: False,
    },
    d.max_batcher_fee == 2_000_000,
    d.expiry_setting_opt == Some((1_796_968_395_000, 300_000)),
  }
}

test minswap_probe_refused_as_is() fail {
  // Its canceller is a key, not the receiver script.
  minswap_terms(probe_lp(), decode(minswap_probe), probe_minswap_receiver).fee > 0
}

test minswap_probe_terms_with_script_canceller() {
  let canceller: Data = OAMSpendScript(probe_minswap_receiver)
  let no_tip: Data = Some((1_796_968_395_000, 0))
  let data =
    replace_field(decode(minswap_probe), 0, canceller)
      |> replace_field(8, no_tip)
  minswap_terms(probe_lp(), data, probe_minswap_receiver) == LegTerms {
    offer_lovelace: 5_000_000,
    offer_token: 0,
    receive_lovelace: 0,
    receive_token: 412_679_958,
    fee: 2_000_000,
    expiry: Some(1_796_968_395_000),
  }
}

test minswap_probe_with_tip_refused() fail {
  // This order lets whoever cancels it after expiry keep 0.3 ADA.
  let canceller: Data = OAMSpendScript(probe_minswap_receiver)
  let data = replace_field(decode(minswap_probe), 0, canceller)
  minswap_terms(probe_lp(), data, probe_minswap_receiver).fee > 0
}

test minswap_probe_other_pool_refused() fail {
  let canceller: Data = OAMSpendScript(probe_minswap_receiver)
  let no_tip: Data = Some((1_796_968_395_000, 0))
  let data =
    replace_field(decode(minswap_probe), 0, canceller)
      |> replace_field(8, no_tip)
  let other = AssetClass { ..probe_lp(), name: #"00" }
  minswap_terms(other, data, probe_minswap_receiver).fee > 0
}

test sundae_probe_decodes() {
  expect d: SundaeOrderDatum = decode(sundae_probe)
  let Fixed { address, datum } = d.destination
  let returned: Data = Some(builtin.constr_data(0, [builtin.b_data("handoff")]))
  and {
    address.payment_credential == Script(probe_sundae_destination),
    datum == returned,
    d.budget == 3_000_000,
    d.max_per_execution == 1_280_000,
    list.length(d.constraints) == 2,
  }
}

test sundae_probe_refused_as_is() fail {
  // Owned by a key, not by the destination script.
  sundae_terms(
    sundae_swap_module,
    fairness(),
    decode(sundae_probe),
    probe_sundae_destination,
    mint_token(),
  ).fee > 0
}

test sundae_probe_terms_with_script_owner() {
  let owner = builtin.constr_data(6, [builtin.b_data(probe_sundae_destination)])
  let data = replace_field(decode(sundae_probe), 0, owner)
  sundae_terms(
    sundae_swap_module,
    fairness(),
    data,
    probe_sundae_destination,
    mint_token(),
  ) == LegTerms {
    offer_lovelace: 5_000_000,
    offer_token: 0,
    receive_lovelace: 0,
    receive_token: 1_373_989,
    fee: 3_000_000,
    expiry: None,
  }
}

test sundae_probe_other_token_refused() fail {
  let owner = builtin.constr_data(6, [builtin.b_data(probe_sundae_destination)])
  let data = replace_field(decode(sundae_probe), 0, owner)
  sundae_terms(
    sundae_swap_module,
    fairness(),
    data,
    probe_sundae_destination,
    AssetClass { ..mint_token(), name: "MNGO" },
  ).fee > 0
}

test sundae_third_party_decodes() {
  // Same layout in an order the vault did not build; destination datum `None`.
  expect d: SundaeOrderDatum = decode(sundae_third_party)
  expect [(module, params), (fairness_module, unit)] = d.constraints
  let swap = builtin.un_constr_data(params)
  expect [offer, _] = swap.2nd
  expect [(offer_asset, amount)]: List<(AssetClass, Int)> = offer
  let none: Data = builtin.constr_data(1, [])
  and {
    module == sundae_swap_module,
    fairness_module == sundae_fairness_module,
    unit == builtin.constr_data(0, []),
    swap.1st == 2,
    offer_asset == AssetClass { policy: "", name: "" },
    amount == 1_159_896,
    d.destination.datum == none,
    d.budget == 1_280_000,
  }
}

// Pool datums read from preprod: the ADA/tUSD Minswap V2 pool and the
// SundaeSwap pool, before they were deepened.

const minswap_pool_datum =
  #"d8799fd8799fd87a9f581cfb39ea6bb975ea6de4a2c51572234dc584c89beccc09a49934389e51ffffd8799f4040ffd8799f581c2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b04474555344ff1a0143b0141a01e83afc1a00d6b5ff18641864d8799f190682ffd87980ff"

const sundae_pool_datum =
  #"d8799f9f9fd8799f4040ff1a01e84800ff9fd8799f581c2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b04474555344ff1a00e28574ffff1abd8edbd41abd8af3001abd8af300581c30e0f2a46cf6e68cc76876f8e0ff2241876d5a0f75b1ba43c66b954b9fd8799f1864d87a809f581cb22b5293a1d6265a5a02564436bf35f6f3cef85654f565c2759cce4b581c1735ce824f52913fdae7e03a9005c35b4eb56aaa793c51d1b20e904d581ce2a916c7a20f53970e7270dd27918b5104a3dfe06dcf47ecd0395844ffffd8799f18c8d87a809f581ccb4795b8c101099e2bd0f8923c6f10f618ab1f2b552b8c18ffb25416ffffd8799f01d87a809f581cd0fe277f9969b57c3c265311b4dfff277588ae036fc0c408d367d515ffffff9f9f581cb22b5293a1d6265a5a02564436bf35f6f3cef85654f565c2759cce4b582046a0bc7a934cf96e6a6b6632db82280a08863817e51a10af4076abe8a7659333ff9f581c1735ce824f52913fdae7e03a9005c35b4eb56aaa793c51d1b20e904d5820eb6bb8b0bf94e9d1bfa3870659f3082e15e247eaf9b3eb586d4492285d33d55fff9f581ce2a916c7a20f53970e7270dd27918b5104a3dfe06dcf47ecd03958444180ff9f581ccb4795b8c101099e2bd0f8923c6f10f618ab1f2b552b8c18ffb254165820b7afc0e9c25e4fa2933e0ed75b11024f44b271223ddeb5e919c9ed09489e29a1ff9f581cd0fe277f9969b57c3c265311b4dfff277588ae036fc0c408d367d5155820c8fe18899b9e814e006db1238bddcf49041592351085b939edf91305272ae674ffff1a004c4b40d87980ff"

fn preprod_tusd() -> AssetClass {
  AssetClass {
    policy: #"2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b0",
    name: "tUSD",
  }
}

fn pool_input(value: assets.Assets, datum: ByteArray) -> Input {
  Input {
    output_reference: transaction.OutputReference { transaction_id: #"", output_index: 0 },
    output: transaction.Output {
      address: address.from_script(#"00"),
      value,
      datum: InlineDatum(decode(datum)),
      reference_script: None,
    },
  }
}

fn minswap_pool_input() -> Input {
  pool_input(
    assets.from_lovelace(36_500_000)
      |> assets.add(probe_lp().policy, minswap_pool_nft_name, 1),
    minswap_pool_datum,
  )
}

fn sundae_pool_nft() -> AssetClass {
  AssetClass {
    policy: #"a7a054cbb875e4882f1f3248a078643e66f3d00271c0a74f4d85b477",
    name: #"000de14030e0f2a46cf6e68cc76876f8e0ff2241876d5a0f75b1ba43c66b954b",
  }
}

fn sundae_venue() -> Venue {
  Sundae {
    rule: Anything,
    swap_module: sundae_swap_module,
    other_constraints: fairness(),
    pool_nft: sundae_pool_nft(),
    price_num: 53,
    price_den: 100,
    fee_bps: 50,
  }
}

fn sundae_pool_input() -> Input {
  let pool_nft = sundae_pool_nft()
  pool_input(
    assets.from_lovelace(37_336_597)
      |> assets.add(pool_nft.policy, pool_nft.name, 1),
    sundae_pool_datum,
  )
}

test minswap_pool_reads_reserves() {
  let venue = MinswapV2 { rule: Anything, lp_asset: probe_lp() }
  expect Some(pool) =
    find_pool(venue, [sundae_pool_input(), minswap_pool_input()], preprod_tusd())
  and {
    pool == ConstantProduct {
      lovelace: 31_996_668,
      token: 14_071_295,
      fee_ada_in: 100,
      fee_token_in: 100,
    },
    // 2 ADA in, as a test swap on preprod.
    pool_out(pool, True, 2_000_000) == 820_008,
    pool_price(pool) == (14_071_295, 31_996_668),
  }
}

test minswap_pool_other_pair_ignored() {
  let venue = MinswapV2 { rule: Anything, lp_asset: probe_lp() }
  find_pool(
    venue,
    [minswap_pool_input()],
    AssetClass { ..preprod_tusd(), name: "tEUR" },
  ) == None
}

test sundae_pool_reads_reserves() {
  expect Some(pool) =
    find_pool(sundae_venue(), [minswap_pool_input(), sundae_pool_input()], preprod_tusd())
  and {
    pool == ConstantSum {
      lovelace: 32_000_000,
      token: 14_845_300,
      price_num: 53,
      price_den: 100,
      fee_bps: 50,
    },
    // 2 ADA in: 1.06 tUSD less 0.5 %, as a test swap on preprod received.
    pool_out(pool, True, 2_000_000) == 1_054_700,
    // More than the pool holds is capped at its reserve.
    pool_out(pool, True, 100_000_000) == 14_845_300,
  }
}

test sundae_pool_missing() {
  find_pool(sundae_venue(), [minswap_pool_input()], preprod_tusd()) == None
}
