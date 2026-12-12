//// Rules of the Handoff vault. The validator in validators/vault.ak
//// routes each redeemer here. See spec/vault.md.
////
//// Reused from ContractsLibrary as it is: `get_settings_datum` (Settings
//// read), `payout_datums_valid` with `data_satisfies` (venue datum rule),
//// `only_allowed_assets_moved` (asset allow-list).

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/interval.{Finite}
use aiken/math
use cardano/address.{Script}
use cardano/assets.{AssetName, Assets, PolicyId, ada_asset_name, ada_policy_id}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Spend, Transaction,
}
use contracts_library/settings/utils.{get_settings_datum}
use contracts_library/smart_wallet/withdrawal_scripts/asset_list_logic.{
  only_allowed_assets_moved,
}
use contracts_library/smart_wallet/withdrawal_scripts/recipient_datum_logic.{
  DataCheck, data_satisfies, payout_datums_valid,
}
use handoff/dex.{Pool, find_pool, leg_terms, pool_out, pool_price}
use handoff/types.{
  Arbitrage, AssetClass, Cancel, ChargeFees, Deposit, Merge, MinswapV2, Open,
  Sundae, VaultAction, VaultSettings, VaultSettingsDatum, VaultState, Venue,
  Window, Withdraw,
}

pub const thread_name: AssetName = "vault"

pub const share_name: AssetName = "HPS"

pub const ord_name: AssetName = "ORD"

/// Longest validity range of an Open or of a transaction that closes the
/// books, so neither the window nor the withdrawal window it sets can be
/// pushed far into the future.
pub const max_validity_ms = 900_000

pub const year_ms = 31_536_000_000

/// Shares outstanding are 0 or at least this many, so a sole holder cannot
/// shrink the supply to a few shares and re-price them with a donation.
pub const min_shares = 1_000_000

pub type Params {
  settings_policy: PolicyId,
  settings_name: AssetName,
  token_policy: PolicyId,
  token_name: AssetName,
}

pub fn is_state(output: Output, own_hash: PolicyId) -> Bool {
  output.address.payment_credential == Script(own_hash) && assets.has_nft(
    output.value,
    own_hash,
    thread_name,
  )
}

fn settings_unchecked(tx: Transaction, p: Params) -> VaultSettings {
  let datum = get_settings_datum(tx, p.settings_policy, p.settings_name)
  expect wrapped: VaultSettingsDatum = datum.current
  wrapped.settings
}

pub fn read_settings(tx: Transaction, p: Params) -> VaultSettings {
  let s = settings_unchecked(tx, p)
  // A bad value here would block every close or widen the band past use.
  expect and {
      s.period_ms > 0,
      s.max_loss_per_period >= 0,
      s.max_price_deviation_bps <= 1_000,
      s.max_legs_per_window >= 2,
      list.all(
        s.venues,
        fn(v) {
          when v.2nd is {
            Sundae { price_num, price_den, .. } -> price_num > 0 && price_den > 0
            _ -> True
          }
        },
      ),
    }
  s
}

fn token_class(p: Params) -> AssetClass {
  AssetClass { policy: p.token_policy, name: p.token_name }
}

/// The pool `venue` trades on, which the transaction must reference.
fn venue_pool(tx: Transaction, venue: Venue, p: Params) -> Pool {
  expect Some(pool) = find_pool(venue, tx.reference_inputs, token_class(p))
  pool
}

/// Every quantity in `b` is matched or exceeded in `a`.
pub fn value_geq(a: Assets, b: Assets) -> Bool {
  list.all(
    assets.flatten(b),
    fn(entry) {
      let (policy, name, qty) = entry
      assets.quantity_of(a, policy, name) >= qty
    },
  )
}

fn token_of(value: Assets, p: Params) -> Int {
  assets.quantity_of(value, p.token_policy, p.token_name)
}

fn add_lovelace(value: Assets, qty: Int) -> Assets {
  assets.add(value, ada_policy_id, ada_asset_name, qty)
}

fn no_marked_inputs(tx: Transaction, own_hash: PolicyId) -> Bool {
  !list.any(
    tx.inputs,
    fn(i) { assets.quantity_of(i.output.value, own_hash, ord_name) != 0 },
  )
}

/// The state UTxO holds only ADA, the vault's token and the thread NFT, so
/// nobody can bloat it until it no longer fits in a transaction.
pub fn clean_value(value: Assets, own_hash: PolicyId, p: Params) -> Bool {
  list.all(
    assets.flatten(value),
    fn(entry) {
      let (policy, name, _qty) = entry
      or {
        policy == ada_policy_id,
        policy == p.token_policy && name == p.token_name,
        policy == own_hash && name == thread_name,
      }
    },
  )
}

/// A leg holds only ADA, the vault's token and its ORD.
fn leg_value_clean(value: Assets, own_hash: PolicyId, p: Params) -> Bool {
  list.all(
    assets.flatten(value),
    fn(entry) {
      let (policy, name, _qty) = entry
      or {
        policy == ada_policy_id,
        policy == p.token_policy && name == p.token_name,
        policy == own_hash && name == ord_name,
      }
    },
  )
}

/// The one output carrying the thread NFT: same address as the state input,
/// inline `VaultState`, no reference script, clean value.
fn state_output(
  tx: Transaction,
  own_input: Output,
  own_hash: PolicyId,
  p: Params,
) -> (Output, VaultState) {
  expect [out] = list.filter(
    tx.outputs,
    fn(o) { assets.quantity_of(o.value, own_hash, thread_name) != 0 },
  )
  expect out.address == own_input.address
  expect out.reference_script == None
  expect assets.quantity_of(out.value, own_hash, thread_name) == 1
  expect clean_value(out.value, own_hash, p)
  expect InlineDatum(raw) = out.datum
  expect state: VaultState = raw
  (out, state)
}

fn signed_by_agent(tx: Transaction, settings: VaultSettings) -> Bool {
  list.has(tx.extra_signatories, settings.agent)
}

fn lower_bound(tx: Transaction) -> Int {
  expect Finite(t) = tx.validity_range.lower_bound.bound_type
  t
}

fn upper_bound(tx: Transaction) -> Int {
  expect Finite(t) = tx.validity_range.upper_bound.bound_type
  t
}

fn venue_rule(venue: Venue) -> DataCheck {
  when venue is {
    MinswapV2 { rule, .. } -> rule
    Sundae { rule, .. } -> rule
  }
}

/// Totals over a window's legs.
type Book {
  legs: Int,
  held_lovelace: Int,
  held_token: Int,
  /// Per asset, what the legs return at their limits less what they take.
  net_lovelace: Int,
  net_token: Int,
  /// Spot price of the first leg's pool, tUSD per lovelace.
  price_num: Int,
  price_den: Int,
}

/// `limit` lies within `bps` of `expected`.
pub fn within_band(limit: Int, expected: Int, bps: Int) -> Bool {
  and {
    expected > 0,
    limit * 10_000 >= expected * ( 10_000 - bps ),
    limit * 10_000 <= expected * ( 10_000 + bps ),
  }
}

fn open_book(
  tx: Transaction,
  settings: VaultSettings,
  window_end: Int,
  own_hash: PolicyId,
  p: Params,
) -> Book {
  let token = AssetClass { policy: p.token_policy, name: p.token_name }
  list.foldl(
    tx.outputs,
    Book(0, 0, 0, 0, 0, 0, 0),
    fn(o, book) {
      when pairs.get_first(settings.venues, o.address.payment_credential) is {
        None -> book
        Some(venue) -> {
          expect InlineDatum(raw) = o.datum
          let t = leg_terms(venue, raw, own_hash, token)
          let pool = venue_pool(tx, venue, p)
          let ada_in = t.offer_lovelace > 0
          let expected =
            pool_out(
              pool,
              ada_in,
              if ada_in {
                t.offer_lovelace
              } else {
                t.offer_token
              },
            )
          let held_lovelace = assets.lovelace_of(o.value)
          let held_token = token_of(o.value, p)
          expect and {
              assets.quantity_of(o.value, own_hash, ord_name) == 1,
              leg_value_clean(o.value, own_hash, p),
              o.reference_script == None,
              t.fee <= settings.max_batcher_fee,
              held_lovelace >= t.offer_lovelace + t.fee,
              held_token >= t.offer_token,
              // The limit is what the pool pays for this size, give or take
              // the band.
              within_band(
                t.receive_lovelace + t.receive_token,
                expected,
                settings.max_price_deviation_bps,
              ),
              when t.expiry is {
                Some(e) -> e <= window_end
                None -> True
              },
            }
          let (price_num, price_den) =
            if book.legs == 0 {
              pool_price(pool)
            } else {
              (book.price_num, book.price_den)
            }
          Book {
            legs: book.legs + 1,
            held_lovelace: book.held_lovelace + held_lovelace,
            held_token: book.held_token + held_token,
            net_lovelace: book.net_lovelace + t.receive_lovelace - t.offer_lovelace - t.fee,
            net_token: book.net_token + t.receive_token - t.offer_token,
            price_num,
            price_den,
          }
        }
      }
    },
  )
}

/// A window's result in lovelace, with tUSD valued at `num / den` tUSD per
/// lovelace, rounded down.
pub fn window_result(w: Window, a2: Int, u2: Int, num: Int, den: Int) -> Int {
  ( ( a2 - w.start_lovelace ) * num + ( u2 - w.start_token ) * den ) / num
}

/// Every venue's pool price at close. Each pool must be referenced, so the
/// closer cannot choose which one values the window.
fn close_prices(tx: Transaction, settings: VaultSettings, p: Params) -> List<(Int, Int)> {
  list.map(settings.venues, fn(v) { pool_price(venue_pool(tx, v.2nd, p)) })
}

/// The state after the books close at `t0`..`t1` with the state output
/// holding `a2` lovelace and `u2` tUSD. The window is valued at the lowest
/// result over Open's price and every venue's price at close. Batcher fees
/// paid are already in `a2`.
fn close_books(
  state_in: VaultState,
  settings: VaultSettings,
  prices: List<(Int, Int)>,
  a2: Int,
  u2: Int,
  t0: Int,
  t1: Int,
) -> VaultState {
  expect Some(w) = state_in.window
  expect t1 - t0 <= max_validity_ms
  let result =
    list.foldl(
      prices,
      window_result(w, a2, u2, w.price_num, w.price_den),
      fn(price, r) { math.min(r, window_result(w, a2, u2, price.1st, price.2nd)) },
    )
  let loss = math.max(-result, 0)
  let p_end = ( t1 / settings.period_ms + 1 ) * settings.period_ms
  // A period earlier than the stored one is charged to the stored one.
  let (period_end, period_loss) = if p_end > state_in.period_end {
    (p_end, loss)
  } else {
    (state_in.period_end, state_in.period_loss + loss)
  }
  let halted_until = if period_loss > settings.max_loss_per_period {
    period_end
  } else {
    state_in.halted_until
  }
  VaultState {
    ..state_in,
    pending: 0,
    window: None,
    period_end,
    period_loss,
    halted_until,
    trade_after: t1 + settings.withdraw_window_ms,
  }
}

/// `Merge` and `Cancel`: every spent vault UTxO and, under `Cancel`, every
/// spent live leg goes into the state, less the ORD burned.
fn settle(
  cancel: Bool,
  p: Params,
  state_in: VaultState,
  out: Output,
  state_out: VaultState,
  own_mint: Pairs<AssetName, Int>,
  own_hash: PolicyId,
  tx: Transaction,
) -> Bool {
  let vault_cred = Script(own_hash)
  let (total, k, live, swept) = list.foldl(
    tx.inputs,
    (assets.zero, 0, 0, 0),
    fn(i, acc) {
      let (total, k, live, swept) = acc
      let value = i.output.value
      let ord = assets.quantity_of(value, own_hash, ord_name)
      if i.output.address.payment_credential == vault_cred {
        (assets.merge(total, value), k + ord, live, swept + 1)
      } else if ord != 0 {
        (assets.merge(total, value), k + ord, live + 1, swept)
      } else {
        (total, k, live, swept)
      }
    },
  )
  let pending = state_in.pending - k
  let closes = state_in.pending > 0 && pending == 0
  let authorised = if cancel {
    // Unchecked, so legs can come home while Settings are being repaired.
    let settings = settings_unchecked(tx, p)
    signed_by_agent(tx, settings) || when state_in.window is {
      Some(w) ->
        when tx.validity_range.lower_bound.bound_type is {
          Finite(t0) -> t0 > w.window_end
          _ -> False
        }
      None -> False
    }
  } else {
    live == 0
  }
  let expected = if closes {
    let settings = read_settings(tx, p)
    close_books(
      state_in,
      settings,
      close_prices(tx, settings, p),
      assets.lovelace_of(out.value),
      token_of(out.value, p),
      lower_bound(tx),
      upper_bound(tx),
    )
  } else {
    VaultState { ..state_in, pending }
  }
  and {
    authorised,
    // Something besides the state comes back, so nobody can hold the state
    // with empty Merges.
    swept > 1 || live > 0,
    pending >= 0,
    own_mint == if k == 0 {
      []
    } else {
      [Pair(ord_name, -k)]
    },
    value_geq(out.value, assets.add(total, own_hash, ord_name, -k)),
    state_out == expected,
  }
}

pub fn validate_state(
  p: Params,
  action: VaultAction,
  own_input: Output,
  own_hash: PolicyId,
  tx: Transaction,
) -> Bool {
  expect InlineDatum(raw_in) = own_input.datum
  expect state_in: VaultState = raw_in
  let in_value = own_input.value
  let own_mint = dict.to_pairs(assets.tokens(tx.mint, own_hash))
  let (out, state_out) = state_output(tx, own_input, own_hash, p)
  let a = assets.lovelace_of(in_value)
  let u = token_of(in_value, p)
  let a2 = assets.lovelace_of(out.value)
  let u2 = token_of(out.value, p)
  when action is {
    Merge -> settle(False, p, state_in, out, state_out, own_mint, own_hash, tx)

    Cancel -> settle(True, p, state_in, out, state_out, own_mint, own_hash, tx)

    Deposit -> {
      let settings = read_settings(tx, p)
      expect [Pair(name, minted)] = own_mint
      let s = state_in.shares
      let da = a2 - a
      let du = u2 - u
      let ratio_ok = if s == 0 {
        // One share per lovelace, so the first deposit cannot set a coarse
        // share price.
        minted == da && minted >= min_shares
      } else {
        minted * a <= da * s && ( u == 0 || minted * u <= du * s )
      }
      and {
        !settings.paused,
        no_marked_inputs(tx, own_hash),
        state_in.pending == 0,
        name == share_name,
        minted > 0,
        ratio_ok,
        da >= settings.min_deposit_lovelace,
        value_geq(out.value, in_value),
        a2 <= settings.deposit_cap,
        state_out == VaultState { ..state_in, shares: s + minted },
      }
    }

    Withdraw -> {
      expect [Pair(name, burned)] = own_mint
      let b = -burned
      let s = state_in.shares
      let required = in_value
        |> add_lovelace(-(b * a / s))
        |> assets.add(p.token_policy, p.token_name, -(b * u / s))
      and {
        no_marked_inputs(tx, own_hash),
        state_in.pending == 0,
        name == share_name,
        b > 0,
        b <= s,
        s - b == 0 || s - b >= min_shares,
        value_geq(out.value, required),
        state_out == VaultState { ..state_in, shares: s - b },
      }
    }

    Arbitrage -> {
      let settings = read_settings(tx, p)
      and {
        !settings.paused,
        signed_by_agent(tx, settings),
        lower_bound(tx) >= state_in.halted_until,
        no_marked_inputs(tx, own_hash),
        own_mint == [],
        a2 >= a,
        u2 >= u,
        a2 - a >= settings.min_profit_lovelace || u2 - u >= settings.min_profit_token,
        state_out == state_in,
      }
    }

    Open -> {
      let settings = read_settings(tx, p)
      let t0 = lower_bound(tx)
      let t1 = upper_bound(tx)
      expect Some(w) = state_out.window
      let book = open_book(tx, settings, w.window_end, own_hash, p)
      and {
        !settings.paused,
        signed_by_agent(tx, settings),
        no_marked_inputs(tx, own_hash),
        state_in.pending == 0,
        t0 >= state_in.trade_after,
        t0 >= state_in.halted_until,
        t1 - t0 <= max_validity_ms,
        book.legs >= 2,
        book.legs <= settings.max_legs_per_window,
        own_mint == [Pair(ord_name, book.legs)],
        // Every venue's pool is referenced, as the close will need.
        list.all(
          settings.venues,
          fn(v) { find_pool(v.2nd, tx.reference_inputs, token_class(p)) != None },
        ),
        // Every output at a venue satisfies that venue's datum rule.
        payout_datums_valid(
          tx,
          Script(own_hash),
          fn(address, datum) {
            when
              pairs.get_first(settings.venues, address.payment_credential)
            is {
              None -> True
              Some(venue) ->
                when datum is {
                  InlineDatum(data) -> data_satisfies(data, venue_rule(venue))
                  _ -> False
                }
            }
          },
        ),
        w.window_end <= t0 + settings.max_window_ms,
        // Paired-limit rule: if every leg fills at its limits, nothing is lost
        // and one asset gains at least its minimum profit.
        book.net_lovelace >= 0,
        book.net_token >= 0,
        book.net_lovelace >= settings.min_profit_lovelace || book.net_token >= settings.min_profit_token,
        book.held_lovelace <= settings.max_leg_lovelace,
        book.held_token <= settings.max_leg_token,
        a2 + book.held_lovelace == a,
        u2 + book.held_token == u,
        only_allowed_assets_moved(
          tx,
          Script(own_hash),
          thread_name,
          settings.allowed_assets,
        ),
        state_out == VaultState {
          ..state_in,
          pending: book.legs,
          window: Some(
            Window {
              start_lovelace: a,
              start_token: u,
              price_num: book.price_num,
              price_den: book.price_den,
              window_end: w.window_end,
            },
          ),
        },
      }
    }

    ChargeFees -> {
      let settings = read_settings(tx, p)
      let s = state_in.shares
      let t = lower_bound(tx)
      let f =
        fee_shares(s, t - state_in.last_fee_time, settings.mgmt_fee_bps)
      and {
        no_marked_inputs(tx, own_hash),
        state_in.pending == 0,
        s > 0,
        t >= state_in.last_fee_time,
        // A zero charge would reset the fee clock for free.
        f > 0,
        own_mint == [Pair(share_name, f)],
        list.any(
          tx.outputs,
          fn(o) {
            o.address == settings.fee_recipient && assets.quantity_of(
              o.value,
              own_hash,
              share_name,
            ) >= f
          },
        ),
        value_geq(out.value, in_value),
        state_out == VaultState { ..state_in, shares: s + f, last_fee_time: t },
      }
    }
  }
}

/// Management fee in shares for `elapsed` ms at `mgmt_bps` a year.
pub fn fee_shares(s: Int, elapsed: Int, mgmt_bps: Int) -> Int {
  s * mgmt_bps * elapsed / ( 10_000 * year_ms )
}

/// A vault UTxO without the thread NFT (a return or a stray) may be spent only
/// alongside the state UTxO spent with `Merge` or `Cancel`.
pub fn validate_stray(tx: Transaction, own_hash: PolicyId) -> Bool {
  expect Some(state_input) = list.find(
    tx.inputs,
    fn(i) { is_state(i.output, own_hash) },
  )
  expect Some(raw) = pairs.get_first(
    tx.redeemers,
    Spend(state_input.output_reference),
  )
  expect action: VaultAction = raw
  action == Merge || action == Cancel
}

/// The `Init` mint: spends the seed, mints one thread NFT into a fresh state.
pub fn validate_init(
  tx: Transaction,
  own_hash: PolicyId,
  seed: OutputReference,
  p: Params,
) -> Bool {
  expect [out] = list.filter(tx.outputs, fn(o) { is_state(o, own_hash) })
  expect InlineDatum(raw) = out.datum
  expect state: VaultState = raw
  and {
    list.any(tx.inputs, fn(i) { i.output_reference == seed }),
    dict.to_pairs(assets.tokens(tx.mint, own_hash)) == [Pair(thread_name, 1)],
    // No stake part: nobody else collects rewards on the pool's ADA.
    out.address == address.from_script(own_hash),
    out.reference_script == None,
    // The fee clock starts at Init.
    state.last_fee_time >= lower_bound(tx),
    state.last_fee_time <= upper_bound(tx),
    state == VaultState {
      shares: 0,
      pending: 0,
      window: None,
      period_end: 0,
      period_loss: 0,
      halted_until: 0,
      trade_after: 0,
      last_fee_time: state.last_fee_time,
    },
    clean_value(out.value, own_hash, p),
  }
}
