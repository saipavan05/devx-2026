# Two-way order book (`order_book`)

An order venue that needs no outside liquidity: anyone can post an order, and
anyone can fill it in either direction. The vault takes two crossing orders on
it in one transaction (feature 1, see [`vault.md`](vault.md)). The design
follows the two-way swaps in ContractsLibrary's
[`docs/order-book-distributed-swaps/exploration.md`](https://github.com/input-output-hk/contracts-library/blob/main/docs/order-book-distributed-swaps/exploration.md)
(`input-output-hk/contracts-library`), which is modelled on
[cardano-swaps](https://github.com/fallen-icarus/cardano-swaps) (Apache-2.0).
The validator is written from scratch.

## Datum

```
OrderDatum {
  owner: Credential,               -- receives proceeds and may close
  asset_a: AssetClass,             -- e.g. ADA (policy "", name "")
  asset_b: AssetClass,             -- e.g. tUSD
  ask_num: Int, ask_den: Int,      -- taker buys A, paying ask_num/ask_den B per A
  bid_num: Int, bid_den: Int,      -- taker sells A, receiving bid_num/bid_den B per A
  prev_input: Option<OutputReference>,
}
```

`owner` is the first field, so a venue rule in a vault's Settings can pin it
with the library `DataCheck`
`Constr { index: 0, fields: [Equals(vault_credential), Anything, ...] }`.

## Redeemer

`Fill | Close`

## Rules

**Fill** (anyone). The continuation is the output whose inline datum equals
the input datum with `prev_input = Some(own input reference)`. It sits at the
same address and carries no reference script. Let `dA`, `dB` be the change of
each asset from the order input to the continuation.
- Prices are positive, the two assets differ, and `bid <= ask`
  (`bid_num * ask_den <= ask_num * bid_den`).
- `dA < 0` (taker buys A): `dB * ask_den >= -dA * ask_num`.
- `dB < 0` (taker sells A): `dA * bid_num >= -dB * bid_den`.
- Both negative: rejected.
- No other asset may change, except that lovelace may increase when ADA is not
  one of the pair.

The validator takes the first output with the expected datum. A second output
with the same datum only adds the taker's own value. Proceeds stay in the
order; nothing is paid out to the owner during a fill.

**Close** (owner). A key owner must sign. A script owner must have an input at
its credential spent in the same transaction; that script's own validator then
decides.

## Invariants

1. A fill never lowers the order's value at its own prices.
2. The continuation names the input it continues (`prev_input`), so one
   continuation cannot satisfy two order inputs.
3. Only the owner can take value out of an order other than through fills.
