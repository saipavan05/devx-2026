//// Read-only adapters for DEX order datums: Minswap V2 and SundaeSwap (the
//// "v4" order format observed on preprod). Each turns a leg's datum into the
//// numbers the vault checks, and refuses (fails) any datum it does not accept.
//// See spec/vault.md, the Open rules.

use aiken/builtin
use aiken/cbor
use aiken/collection/list
use aiken/math
use cardano/address.{Address, Script}
use cardano/assets.{PolicyId, ada_asset_name, ada_policy_id}
use handoff/types.{AssetClass, MinswapV2, Sundae, Venue}

/// What one leg offers, its minimum receive, the most its batcher (or a
/// canceller's tip) can take in lovelace, and its expiry. Exactly one of the
/// offers and one of the receives is positive; the others are zero.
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
  expect and {
      d.canceller == OAMSpendScript(vault_hash),
      d.success_receiver.payment_credential == Script(vault_hash),
      d.refund_receiver.payment_credential == Script(vault_hash),
      d.lp_asset == lp_asset,
      amount > 0,
      minimum_receive > 0,
    }
  let fee = math.max(d.max_batcher_fee, tip)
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
  let Fixed { address, .. } = d.destination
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
      address.payment_credential == Script(vault_hash),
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
  let data = replace_field(decode(minswap_probe), 0, canceller)
  minswap_terms(probe_lp(), data, probe_minswap_receiver) == LegTerms {
    offer_lovelace: 5_000_000,
    offer_token: 0,
    receive_lovelace: 0,
    receive_token: 412_679_958,
    fee: 2_000_000,
    expiry: Some(1_796_968_395_000),
  }
}

test minswap_probe_other_pool_refused() fail {
  let canceller: Data = OAMSpendScript(probe_minswap_receiver)
  let data = replace_field(decode(minswap_probe), 0, canceller)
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
