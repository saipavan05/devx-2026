//// Pricing rules of the two-way order venue. See spec/order-book.md.

use aiken/collection/list
use cardano/assets.{Assets, ada_policy_id}
use handoff/types.{OrderDatum}

/// Prices are positive, the pair is two different assets, and the bid does not
/// exceed the ask, so a taker cannot buy and sell back at a profit.
pub fn prices_valid(d: OrderDatum) -> Bool {
  and {
    d.ask_num > 0,
    d.ask_den > 0,
    d.bid_num > 0,
    d.bid_den > 0,
    d.asset_a != d.asset_b,
    d.bid_num * d.ask_den <= d.ask_num * d.bid_den,
  }
}

/// A fill from `before` to `after` respects the order's prices and changes no
/// other asset (lovelace may only grow when ADA is not one of the pair).
pub fn fill_valid(d: OrderDatum, before: Assets, after: Assets) -> Bool {
  let diff = assets.merge(after, assets.negate(before))
  let da = assets.quantity_of(diff, d.asset_a.policy, d.asset_a.name)
  let db = assets.quantity_of(diff, d.asset_b.policy, d.asset_b.name)
  let others_ok = list.all(
    assets.flatten(diff),
    fn(entry) {
      let (policy, name, qty) = entry
      or {
        policy == d.asset_a.policy && name == d.asset_a.name,
        policy == d.asset_b.policy && name == d.asset_b.name,
        policy == ada_policy_id && qty > 0,
      }
    },
  )
  let priced = if da < 0 {
    // Taker bought A, paying B at the ask.
    db * d.ask_den >= -da * d.ask_num
  } else if db < 0 {
    // Taker sold A, receiving B at the bid.
    da * d.bid_num >= -db * d.bid_den
  } else {
    True
  }
  others_ok && priced
}
