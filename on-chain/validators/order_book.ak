use aiken/collection/list
use cardano/address.{Script, VerificationKey}
use cardano/assets.{ada_policy_id}
use cardano/transaction.{InlineDatum, OutputReference, Transaction, find_input}
use handoff/fixtures
use handoff/order
use handoff/types.{Close, Fill, OrderAction, OrderDatum}

// A two-way order. Anyone may fill it in either direction at the datum's
// prices; proceeds stay in the order. Only the owner may close it. See
// spec/order-book.md.

validator order_book {
  spend(
    datum: Option<OrderDatum>,
    redeemer: OrderAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    when redeemer is {
      Close ->
        when d.owner is {
          VerificationKey(key) -> list.has(tx.extra_signatories, key)
          // A script owner decides for itself: its own validator runs because
          // one of its inputs is spent here.
          Script(hash) ->
            list.any(
              tx.inputs,
              fn(input) {
                input.output.address.payment_credential == Script(hash)
              },
            )
        }
      Fill -> {
        expect Some(own_input) = find_input(tx.inputs, own_ref)
        let expected: Data = OrderDatum { ..d, prev_input: Some(own_ref) }
        // The continuation names this input, so it cannot serve another one.
        expect Some(cont) = list.find(
          tx.outputs,
          fn(o) { o.datum == InlineDatum(expected) },
        )
        and {
          order.prices_valid(d),
          cont.address == own_input.output.address,
          cont.reference_script == None,
          order.fill_valid(d, own_input.output.value, cont.value),
        }
      }
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const order_ref = fixtures.oref(1)

fn run(datum: OrderDatum, action: OrderAction, tx: Transaction) -> Bool {
  order_book.spend(Some(datum), action, order_ref, tx)
}

fn fill_tx(
  datum: OrderDatum,
  ada_in: Int,
  usd_in: Int,
  ada_out: Int,
  usd_out: Int,
) -> Transaction {
  let d_out = OrderDatum { ..datum, prev_input: Some(order_ref) }
  fixtures.order_fill_tx(
    order_ref,
    datum,
    ada_in,
    usd_in,
    d_out,
    ada_out,
    usd_out,
  )
}

// Prices: ask 0.5 tUSD per ADA unit (1/2), bid 0.4 (2/5).
fn datum() -> OrderDatum {
  fixtures.order_datum(Script(fixtures.vault_hash), 1, 2, 2, 5)
}

test fill_buy_a_at_ask() {
  // Taker takes 100 lovelace-units of A and pays 50 B.
  run(datum(), Fill, fill_tx(datum(), 1_000, 1_000, 900, 1_050))
}

test fill_buy_a_below_ask() fail {
  run(datum(), Fill, fill_tx(datum(), 1_000, 1_000, 900, 1_049))
}

test fill_sell_a_at_bid() {
  // Taker gives 100 A and takes 40 B.
  run(datum(), Fill, fill_tx(datum(), 1_000, 1_000, 1_100, 960))
}

test fill_sell_a_above_bid() fail {
  run(datum(), Fill, fill_tx(datum(), 1_000, 1_000, 1_100, 959))
}

test fill_both_sides_out() fail {
  run(datum(), Fill, fill_tx(datum(), 1_000, 1_000, 999, 999))
}

test fill_pure_top_up() {
  run(datum(), Fill, fill_tx(datum(), 1_000, 1_000, 1_000, 1_001))
}

test fill_rejects_crossed_prices() fail {
  // bid 1/1 above ask 1/2: free arbitrage, refused.
  let crossed = fixtures.order_datum(Script(fixtures.vault_hash), 1, 2, 1, 1)
  run(crossed, Fill, fill_tx(crossed, 1_000, 1_000, 900, 1_050))
}

test fill_rejects_changed_datum() fail {
  let d = datum()
  let wrong = OrderDatum {
    ..d,
    owner: VerificationKey(fixtures.thief),
    prev_input: Some(order_ref),
  }
  run(
    d,
    Fill,
    fixtures.order_fill_tx(order_ref, d, 1_000, 1_000, wrong, 900, 1_050),
  )
}

test fill_rejects_continuation_without_prev_input() fail {
  // Double-satisfaction guard: a continuation not naming this input.
  let d = datum()
  run(
    d,
    Fill,
    fixtures.order_fill_tx(order_ref, d, 1_000, 1_000, d, 900, 1_050),
  )
}

test fill_rejects_foreign_asset_change() fail {
  let d = datum()
  let tx = fill_tx(d, 1_000, 1_000, 900, 1_050)
  run(d, Fill, fixtures.add_junk_to_first_output(tx))
}

test close_by_script_owner_with_own_input() {
  let tx = fixtures.with_vault_input(fill_tx(datum(), 1_000, 1_000, 0, 0))
  run(datum(), Close, tx)
}

test close_by_stranger() fail {
  run(datum(), Close, fill_tx(datum(), 1_000, 1_000, 0, 0))
}

test close_by_key_owner() {
  let d = fixtures.order_datum(VerificationKey(fixtures.agent), 1, 2, 2, 5)
  let tx = fixtures.signed_by(fill_tx(d, 1_000, 1_000, 0, 0), fixtures.agent)
  run(d, Close, tx)
}

test ada_policy_is_empty() {
  ada_policy_id == ""
}
