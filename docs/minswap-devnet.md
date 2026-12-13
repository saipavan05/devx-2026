# Minswap V2 on the local Yaci devnet

This note describes a private deployment of Minswap DEX V2 on the devnet, with
one test key as the only whitelisted batcher, so the end-to-end tests can
place Minswap orders and have them executed. Credit: the contracts are Minswap Labs'
([minswap-dex-v2](https://github.com/minswap/minswap-dex-v2), commit
`c3293ad435792ba502f5a2b1691c6736e5f167e6`).

Code: `off-chain/src/dex/minswap-devnet.ts`; test:
`off-chain/src/dex/minswap-devnet.integration.test.ts`; blueprint:
`off-chain/vendor/minswap-v2/plutus.json` (see its README for source and
licence).

## Licence

The repository's `LICENSE.md` is GPL-3.0 (the blueprint preamble and
`aiken.toml` say Apache-2.0). Either allows redistributing an unmodified copy
with its licence and a pointer to the source, so the blueprint is vendored
unchanged with `LICENSE.md` beside it.

## 1. What the scripts need (read from the Aiken sources)

Six validators, all Plutus V2, compiled with Aiken v1.0.24:

| Validator (blueprint title) | Parameters | Role |
|---|---|---|
| `authen_minting_policy.validate_authen` | `out_ref: OutputReference` | Mints the factory NFT `MSF`, global setting NFT `MSGS`, pool NFT `MSP`, LP tokens. Its hash is also the script that holds the global setting (`validate_spend_global_setting`, same code). |
| `pool_validator.validate_pool` | `authen_policy_id` | Pool spend: `Batching` only checks that the pool-batching credential is in the withdrawals. |
| `pool_validator.validate_pool_batching` | `authen_policy_id`, `pool_payment_cred` (`ScriptCredential(pool hash)`) | Withdrawal script holding all batch maths. |
| `order_validator.validate_expired_order_cancel` | none | Withdrawal script for "cancel expired order by anyone". |
| `order_validator.validate_order` | `pool_batching_credential`, `expired_order_cancel_credential`, both `Inline(ScriptCredential(hash))` | Order spend: `ApplyOrder` (batching withdrawal present), `CancelOrderByOwner` (canceller auth), `CancelExpiredOrderByAnyone` (expired-cancel withdrawal present). |
| `factory_validator.validate_factory` | `authen_policy_id`, `pool_address: Address`, `pool_batching_stake_credential` | Linked list of LP names; checks a new pool's datum and value. |

Derivation order (from `src/script.ts` upstream): seed out-ref → authen policy
id → pool hash → pool-batching hash → expired-cancel hash (no params) → order
hash → factory hash. To our knowledge nothing is a hard-coded mainnet
constant: there is no batcher licence token in the code (Minswap's
specification mentions one; the code only checks
`GlobalSetting.batchers[batcher_index]`), so a private deployment with its own
batcher is possible.

Constants that matter, to our knowledge (`lib/amm_dex_v2/utils.ak`): token names `MSF`, `MSP`,
`MSGS`; `min_pool_ada` = 4 500 000 lovelace (their specification says 3 ADA; the code
wins); LP name = `sha3_256(sha3_256(policyA‖nameA) ‖ sha3_256(policyB‖nameB))`
(SHA3, not SHA2 as their specification says); fee denominator 10 000, base fee 5–2 000;
initial liquidity = ceil(sqrt(a·b)), 10 LP units stay locked; LP supply minted
is MAX_INT64.

## 2. Deploy sequence on the devnet

1. **DexInitialization** (choose a wallet UTxO as the seed and spend it in the
   same transaction). Mint 1 `MSF` + 1 `MSGS` with redeemer `DexInitialization`
   (Constr 0). Outputs: factory UTxO at the factory address, inline datum
   `{head: #00, tail: #ff×32 00}`, value min-ADA + `MSF`; global setting UTxO at
   the authen script's enterprise address with `GlobalSetting` inline (all six
   roles = `PAMSignature(admin key)`, batchers = `[PAMSignature(admin key)]`),
   value min-ADA + `MSGS`. Exactly one output may sit at the authen script hash.
2. **Reference scripts.** The batching script is about 15.5 kB, so a batch
   transaction cannot carry it inline (16 kB limit). Pool, order, batching and
   expired-cancel scripts are put in outputs at a never-spendable native-script
   address (`any []`). Authen and factory scripts are attached inline (only used
   at init and pool creation).
3. **Stake registration** of the two withdrawal scripts (pool batching,
   expired-order cancel). A zero withdrawal needs a registered reward account.
   They are Plutus V2, and the Conway registration certificate with deposit
   (cert 7) needs a witness that a V2 script cannot give, so the legacy
   certificate 0 (`certificate.legacyStakeRegistration`, no witness) is used.
4. **Create pool** (ADA / token). Spend the factory UTxO with
   `FactoryRedeemer{asset_a, asset_b}` (sorted: ADA first); mint `MSF` 1,
   `MSP` 1, LP MAX_INT64 with `CreatePool` (Constr 1). Outputs: two factory
   UTxOs `(head, lp)` and `(lp, tail)`; pool UTxO at the pool address (the
   exact address passed to the factory; on the devnet: enterprise, no stake
   part) with value `4.5 ADA + a lovelace, b token, MAX - (L - 10) LP, 1 MSP`
   and datum `PoolDatum{Inline(Script(batching)), A, B, L, a, b, fee, fee,
   None, False}`. The creator keeps `L - 10` LP.

## 3. Orders and batching

- Order datum: the layout the preprod batcher accepts, built by
  `orderDatumData` in `off-chain/src/dex/minswap-devnet.ts`.
- Batch (one pool, one order): spend pool (`Batching`, Constr 0) and order
  (`ApplyOrder`, Constr 0) by reference scripts; reference input = global
  setting UTxO; zero withdrawal from the batching script with
  `PoolBatchingRedeemer{batcher_index 0, orders_fee [fee], input_indexes #00,
  pool_input_indexes_opt None, vol_fees [None]}`; required signer = batcher key;
  finite validity range of at most 10 minutes (its midpoint must not pass the
  order's expiry). Every input that is not the pool and not locked by the
  batcher's key is taken as an order, so the batcher's wallet must pay the fee.
- Order outputs come first, in order: output 0 is the receiver output, with
  value `order_in - (fee + amount_in)` lovelace `+ amount_out` of the bought
  token (exact equality), at `success_receiver`, and for a script receiver a
  datum matching `success_receiver_datum` (`EODInlineDatum{hash}`: the output
  must hold the datum inline with that blake2b-256 hash).
- Amounts: `out = (10000 - fee)·in·R_out / (10000·R_in + (10000 - fee)·in)`
  (integer division); with no fee sharing the datum and value reserves move
  by `+in` and `-out`.
- Slippage: if `out < minimum_receive`, a non-killable order makes the batch
  fail; a killable one may be refunded minus the batcher fee.
- Expired cancel by anyone: order spent with `CancelExpiredOrderByAnyone`
  (Constr 2), zero withdrawal from the expired-cancel script, validity lower
  bound strictly after the expiry; output 0 goes to `refund_receiver` with
  every token, lovelace at least `in - max_tip`, and the datum matching
  `refund_receiver_datum`.

## 4. Implementation notes and gotchas found on the devnet

- Parameters are applied with Mesh `applyParamsToScript` (default Mesh data);
  even the parameter-free expired-cancel script must go through it, since
  the hash is taken over the double-CBOR form (`c8b0cc61…c124`, as in the
  blueprint). `OutputReference` for V2 is `Constr 0 [Constr 0 [tx id], index]`.
- The expired-cancel script has no parameters, so its reward account is the
  same for every deployment on a chain. A second deployment on the same
  devnet gets "already registered" from the ledger; `deploy` registers it in
  its own transaction and ignores that refusal.
- Reference scripts sit at the native-script address of `any []`, which no
  one can spend; the wallet never selects them.
- Mesh's `validity({ from })` with a future `from` only warns
  (`VALID_FROM_FUTURE`) and builds; the node refuses it on submit. So "cancel
  before expiry" is not a build-time refusal; the test does not assert it.
- Batch output order: Mesh keeps output parts in order and appends change, so
  the receiver output is placed first and the pool output second.

## 5. API (`off-chain/src/dex/minswap-devnet.ts`)

- `MinswapDevnet.deploy(ctx, adminWallet)` submits init, two reference-script
  transactions and the stake registrations; the admin key is admin and sole
  batcher. Returns an instance holding `deployment` (seed, batcher key, ref
  out-refs) and `scripts` (hashes, addresses). `new MinswapDevnet(ctx,
  deployment)` rebuilds it.
- `createPool(wallet, { assetB, amountA, amountB, feeNumerator, assetA? })`,
  `fetchPool(assetB)`.
- `placeSwapOrder(wallet, { assetB, aToB, amountIn, minimumReceive, receiver?,
  receiverDatum?, refundReceiver?, refundReceiverDatum?, extraAssets?, expiry?,
  killable?, maxBatcherFee?, deposit? })` returns `{ built, order, datum }`.
- `quote(orderUtxo)`, `batchOne(batcherWallet, orderUtxo, { datums?,
  batcherFee? })` (computes amounts as `validate_swap_exact_in`; kills a
  killable order that misses its minimum; a non-killable one fails to build),
  `cancelExpired(anyWallet, orderUtxo, { datums?, tip? })`,
  `cancelByOwner(ownerWallet, orderUtxo)`, `ownerCancelSpend(orderUtxo)` (the
  spend a vault adds to its own `Cancel` when it is the order's
  `OAMSpendScript` canceller). `batchOne` takes `validForMs` to shorten the
  batch's validity range, so an order expiring soon can still be batched.
- Pure helpers: `minswapScripts`, `lpAssetName`, `amountOut`,
  `initialLiquidity`, `orderDatumData`, `bech32AddressData`, `submitAndWait`.
- Builders return an unsigned `BuiltTx`, as `handoff.ts` does; `deploy` is the
  exception, since its steps depend on each other.

## 6. What the test checks

`minswap-devnet.integration.test.ts` deploys, creates a 1 000 ADA /
2 000 000 tMIN pool at 0.3 %, and has the batcher execute a 10 ADA
SwapExactIn order to a native-script receiver with an inline datum and a
marker token; the receiver gets exactly the quoted amount, the marker, the
2 ADA deposit and the datum. A second order with an impossible minimum is
refused, then cancelled after its expiry by a third wallet through the
expired-order withdrawal script.

Not covered: multi-order batches (the `input_indexes` would need the FIFO
sort of upstream `calculateOrderIndexes`), other order types, fee sharing
and dynamic fees, and `cancelByOwner` (implemented, not exercised).
