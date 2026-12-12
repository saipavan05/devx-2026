//// Shared types for Handoff Protocol: the vault, its Settings record and the
//// two-way order venue. See spec/vault.md.

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}
use contracts_library/smart_wallet/withdrawal_scripts/recipient_datum_logic.{
  DataCheck,
}

pub type AssetClass {
  policy: PolicyId,
  name: AssetName,
}

/// An approved DEX order venue. `rule` pins the order datum's structure.
pub type Venue {
  /// `lp_asset` names the ADA/tUSD pool: the only datum field that says which
  /// assets the order trades. The pool UTxO holds the `MSP` NFT of the same
  /// policy.
  MinswapV2 { rule: DataCheck, lp_asset: AssetClass }
  /// The swap module and the exact list of other constraint modules a leg's
  /// order must carry (their params are not covered by `rule`). The pool is
  /// the UTxO holding `pool_nft`; its constant-sum curve is not in its datum,
  /// so the price (tUSD per lovelace) and fee are given here.
  Sundae {
    rule: DataCheck,
    swap_module: ByteArray,
    other_constraints: List<(ByteArray, Data)>,
    pool_nft: AssetClass,
    price_num: Int,
    price_den: Int,
    fee_bps: Int,
  }
}

/// The vault's guardrails, held in the `current` field of a ContractsLibrary
/// Settings UTxO.
pub type VaultSettings {
  paused: Bool,
  agent: VerificationKeyHash,
  venues: Pairs<Credential, Venue>,
  allowed_assets: Pairs<PolicyId, List<AssetName>>,
  min_profit_lovelace: Int,
  min_profit_token: Int,
  max_leg_lovelace: Int,
  max_leg_token: Int,
  max_batcher_fee: Int,
  /// How far a leg's limit may lie from what the pool pays for its size.
  max_price_deviation_bps: Int,
  max_legs_per_window: Int,
  max_window_ms: Int,
  withdraw_window_ms: Int,
  period_ms: Int,
  max_loss_per_period: Int,
  deposit_cap: Int,
  min_deposit_lovelace: Int,
  mgmt_fee_bps: Int,
  fee_recipient: Address,
}

/// `settings_typed` accepts only `Constr(0, [_])`, so the record is wrapped.
pub type VaultSettingsDatum {
  settings: VaultSettings,
}

/// An open window. `price_num / price_den` is the pool price at Open, tUSD per
/// lovelace.
pub type Window {
  start_lovelace: Int,
  start_token: Int,
  price_num: Int,
  price_den: Int,
  window_end: Int,
}

/// Datum of the state UTxO, the one holding the thread NFT.
pub type VaultState {
  shares: Int,
  /// ORD outstanding; 0 means the books are closed.
  pending: Int,
  window: Option<Window>,
  period_end: Int,
  period_loss: Int,
  halted_until: Int,
  trade_after: Int,
  last_fee_time: Int,
}

pub type VaultAction {
  Deposit
  Withdraw
  Arbitrage
  Open
  Cancel
  Merge
  ChargeFees
}

pub type VaultMint {
  Init
  ByState
}

/// Datum of an order at the `order_book` venue. `owner` comes first so a
/// `DataCheck` can pin it by position.
pub type OrderDatum {
  owner: Credential,
  asset_a: AssetClass,
  asset_b: AssetClass,
  ask_num: Int,
  ask_den: Int,
  bid_num: Int,
  bid_den: Int,
  prev_input: Option<OutputReference>,
}

pub type OrderAction {
  Fill
  Close
}
