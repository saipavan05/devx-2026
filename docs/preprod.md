# Preprod deployment and live runs

The vault was deployed to Cardano preprod on 11 December 2026 and run there
the same evening, and again on 13 December 2026. This page lists the
deployment, the test market it trades on, and every transaction of the live
runs. The machine-readable record is
[deployments/preprod.json](../deployments/preprod.json), and the red-team
report is [deployments/red-team-preprod.json](../deployments/red-team-preprod.json).

Transaction links go to `https://preprod.cardanoscan.io/transaction/<hash>`.
Times are UTC, on 11 December 2026 unless a section gives another date.

## Summary

| Run | Result |
|---|---|
| Feature 2, paired legs at SundaeSwap and Minswap V2 | Both legs filled; the vault gained 7.858121 ADA and 0.502513 tUSD, with a booked loss of 0 |
| Feature 1, order-book arbitrage | One transaction took two crossing orders; the vault gained 9.600000 ADA |
| Red team against the live vault | 9 attacks refused by the vault script, 2 stages skipped with reasons |
| 13 December live run | An order-book arbitrage gained 9.600000 ADA; paired legs at SundaeSwap and Minswap V2 gained 12.055672 ADA and 0.502513 tUSD |

Over both runs the vault went from 1,002.000000 ADA and 480.437484 tUSD to
1,019.458121 ADA and 480.939997 tUSD. Shares outstanding stayed at
1,000,000,000.

## The test market

To give the agent a price gap to trade, we built a test market. We minted the test token tUSD (policy
`2683585ff7507ed47ab20d4343a30bd656bed81d8e9c510ffed820b0`, name `tUSD`,
6 decimals) and created ADA/tUSD pools on Minswap V2 and SundaeSwap v4. We
then deepened both pools to about 10,000 ADA each:

| Pool | After deepening | Price | Transaction |
|---|---|---|---|
| Minswap V2 (constant product, 1 % fee) | 9,999.996668 ADA / 4,397.735993 tUSD | about 0.44 tUSD per ADA | [cc26386d…](https://preprod.cardanoscan.io/transaction/cc26386dd35b2f430bc64e765e4343f1ddafe33e8c122c0ead8c2112774dde0f) |
| SundaeSwap v4 (constant sum, 0.5 % fee) | 9,999.999999 ADA / 4,639.15619 tUSD | fixed at 0.53 tUSD per ADA | [7a996234…](https://preprod.cardanoscan.io/transaction/7a9962343347327ff78705afd99424fde8689f2e65835c1f568aebd09ee15cc8) |

The SundaeSwap pool's constant-sum curve quotes a fixed 0.53 tUSD per ADA
until its reserves run out. The Minswap price moves with every trade: the
rehearsal runs moved it, and when the final vault took its first deposit
(which brings tUSD in the Minswap pool's ratio) the ratio was 1,000 ADA to
480.437484 tUSD, about 0.48. The difference between the two venues is the
gap the agent trades. It exists because we set the pools up this way, and it
says nothing about a real market.

## Deployment

The deploy script (`just deploy-preprod`) ran these steps. Each transaction
was confirmed before the next was built.

| Time | Step | Transaction |
|---|---|---|
| 18:15 | Launch the Settings instance, without venues | [5a77c0b6…](https://preprod.cardanoscan.io/transaction/5a77c0b622fe6b5c6f2432064a9295707c1519a164107e1e3b86083a631722f3) |
| 18:16 | Init: mint the vault's thread token into a fresh state | [c844e170…](https://preprod.cardanoscan.io/transaction/c844e170902d4a17383fa6b554b23b9057081d37cbdf91f6991515691037e5ca) |
| 18:17 | Register the vault's stake credential (needed to cancel SundaeSwap legs) | [02aab557…](https://preprod.cardanoscan.io/transaction/02aab557c33e768a48ed86e8b9b0c97010d25005770cdedaeeb3b38d5ea3b180) |
| 18:18 | Publish the vault script as a reference script | [57036680…](https://preprod.cardanoscan.io/transaction/57036680d7078cf3b63a11e7981ff5e3886398b9e3bd9e3fb8cb09997154b965) |
| 18:18 | Publish the order-book script as a reference script | [0a78db83…](https://preprod.cardanoscan.io/transaction/0a78db83493c6ac6bf050760479495f0d6cc77033ab217322eea97748b71493a) |
| 18:19 | Publish the Minswap V2 order script, for cancelling Minswap legs | [ffb18a6f…](https://preprod.cardanoscan.io/transaction/ffb18a6fef6e8422b5e9d8531afe56235776848cb97155debaeacb6bd730ed90) |
| 18:20 | Propose Settings with both venues | [a200a1c6…](https://preprod.cardanoscan.io/transaction/a200a1c6c1896f8dc88107df69217dfd16858cf74c9853c20984b241d9307898) |
| 18:23 | Apply the proposal | [c972f5b0…](https://preprod.cardanoscan.io/transaction/c972f5b0298a16daf4313708e931d80f6a77ec048f5dd9cb1b168200a7acec81) |
| 18:24 | First deposit: 1,000 ADA and 480.437484 tUSD for 1,000,000,000 shares | [8280c722…](https://preprod.cardanoscan.io/transaction/8280c722ea77ce23db26f698e5349651e4a3343c39b2dc6094167b60154f3478) |

The Settings apply delay of this deployment is 0, so Apply could follow
Propose at once. The deployment shows the Propose and Apply path; it does not
show a timelock.

### Addresses and identifiers

| Item | Value |
|---|---|
| Vault address | `addr_test1wz4za0tv87aw7nkgxsgpdmnvhnht9mlxzs63sxkap0sfggqhcp9sn` |
| Vault script hash and token policy | `aa2ebd6c3fbaef4ec8341016ee6cbceeb2efe61435181add0be09420` |
| Vault stake address | `stake_test17z4za0tv87aw7nkgxsgpdmnvhnht9mlxzs63sxkap0sfggqhsla8e` |
| Order book | `addr_test1wpyfl5ax2swq7qddyrvrhkfphmx3f6g5xzphzrwm9n0udrqqyplzj` (script `489fd3a6541c0f01ad20d83bd921becd14e9143083710ddb2cdfc68c`) |
| Settings address | `addr_test1wzklnsdvs32pyuz7rxu7ztqnx3kr0j5ufdmeny2zl94zfmgrv07c0` |
| Settings policy and token name | `adf9c1ac845412705e19b9e12c13346c37ca9c4b77999142f96a24ed`, `settings` |
| Minswap V2 leg address | `addr_test1xrdf2f2x8pq3wwk3yv936ksmt59rz94mm66yzge8zj9pk742967kc0a6aa8vsdqszmhxe08wkth7v9p4rqdd6zlqjssqfg9qqm` (order script `da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a`) |
| Minswap V2 pool LP asset | policy `d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b`, name `6ec7c72e118a0b8bfad06408e1da769f0907beffeccd7f905426ee76fc504d5d` |
| SundaeSwap leg address | `addr_test1xqksvmzxruml8fqa9vh90hctluzvmudv0xwsdjcs8a59lu42967kc0a6aa8vsdqszmhxe08wkth7v9p4rqdd6zlqjssq02jm6f` (order script `2d066c461f37f3a41d2b2e57df0bff04cdf1ac799d06cb103f685ff2`) |
| SundaeSwap pool NFT | policy `a7a054cbb875e4882f1f3248a078643e66f3d00271c0a74f4d85b477`, name `000de14030e0f2a46cf6e68cc76876f8e0ff2241876d5a0f75b1ba43c66b954b` |

Both leg addresses carry the vault's stake credential.

### Settings values

| Setting | Value |
|---|---|
| `paused` | false |
| `min_profit_lovelace`, `min_profit_token` | 1 ADA, 0.5 tUSD |
| `max_leg_lovelace`, `max_leg_token` | 200 ADA, 100 tUSD |
| `max_batcher_fee` | 2.5 ADA |
| `max_price_deviation_bps` | 300 (3 %) |
| `max_legs_per_window` | 2 |
| `max_window_ms` | 1,800,000 (30 minutes) |
| `withdraw_window_ms` | 600,000 (10 minutes) |
| `period_ms`, `max_loss_per_period` | 86,400,000 (one day), 10 ADA |
| `deposit_cap` | 20,000 ADA |
| `min_deposit_lovelace` | 1,000 ADA |
| `mgmt_fee_bps` | 200 (2 % a year) |
| SundaeSwap curve in Settings | `price_num / price_den` = 53 / 100, `fee_bps` = 50 |
| Settings apply delay | 0 |

## Feature 2: paired legs

Vault before: 1,002.000000 ADA and 480.437484 tUSD.

| Time | Step | Transaction |
|---|---|---|
| 18:25 | Open: a SundaeSwap leg offering 190.580275 ADA for at least 99.999995 tUSD, and a Minswap leg selling tUSD for at least 200.709804 ADA. If both fill at their limits, the vault gains at least 6.849529 ADA. | [43fbfde7…](https://preprod.cardanoscan.io/transaction/43fbfde700fc1469679d20b4ff888baf63fe30ba2447e9f8d7f4d784a5a462f1) |
| | SundaeSwap executes its leg: 2 ADA and 100.502508 tUSD return to the vault | [f3bcfbd2…](https://preprod.cardanoscan.io/transaction/f3bcfbd21e2ef30d91d001e6d24de6ddede9405a55a2f5cd627bd47fac849c16) |
| | Minswap executes its leg: 203.718396 ADA return to the vault | [1d00e13e…](https://preprod.cardanoscan.io/transaction/1d00e13ed8461a1f065501f39346767768a7d856129a64e545018d382f9832de) |
| 18:28 | Merge both returns and close the books | [000ce748…](https://preprod.cardanoscan.io/transaction/000ce748eaa5f21b194b0e875a4176394fa934fd9063f36698bc690327f5af92) |

Both legs executed within about a minute of Open. Vault after:
1,009.858121 ADA and 480.939997 tUSD, a gain of 7.858121 ADA and
0.502513 tUSD. No legs pending, period loss 0, shares unchanged.

## Feature 1: order-book arbitrage

The outside orders came from our market simulator, run from a second test
wallet that the operator's wallet funded. The order book also held resting
orders left from the rehearsal, since the order-book script is the same.

| Time | Step | Transaction |
|---|---|---|
| 18:28 | Fund the trader wallet (5 ADA and 25 tUSD) | [99ae45c7…](https://preprod.cardanoscan.io/transaction/99ae45c7f6848d324380327dc13f05b8e47c6e774df29161732d92a88ca3792d) |
| 18:30 | Top up the trader wallet (60 ADA and 1 tUSD) | [5818f5a9…](https://preprod.cardanoscan.io/transaction/5818f5a9c7129237e07bbd63be44b79d745f3274fbec2e8436db5e8ac6da7fce) |
| 18:31 | Simulator posts an order (5 ADA and 20 tUSD, bid 0.5 tUSD per ADA) | [31241c33…](https://preprod.cardanoscan.io/transaction/31241c337654f31435e85dcd307a8e915bae96b35abf14012490ca6c08856db8) |
| 18:38 | Top up the trader wallet (6 ADA and 15 tUSD) | [bcba9899…](https://preprod.cardanoscan.io/transaction/bcba9899d719cc41eec1128c523aae5e6a4f974f4d53002165f0a578fd5432d1) |
| 18:40 | Simulator posts a crossing pair of orders | [9dae3c70…](https://preprod.cardanoscan.io/transaction/9dae3c706c34310934871d0082933bbb84e5f3df2b49a11c68e52f0172c5f545), [846899a1…](https://preprod.cardanoscan.io/transaction/846899a12d8f7ef4dcb9a841c5c533f0131bdb95008b52a24b44ec3a5dfeef85) |
| after 18:41 | Arbitrage: in one transaction the vault sells 38.4 ADA to a bid for 19.2 tUSD and buys 48 ADA from an ask for 19.2 tUSD | [142ca99b…](https://preprod.cardanoscan.io/transaction/142ca99b0d7943d76796344cd7b4c76a89e838973dc8137ec06f2aa62824c951) |

Vault before: 1,009.858121 ADA and 480.939997 tUSD. Vault after:
1,019.458121 ADA and 480.939997 tUSD, a gain of 9.600000 ADA. The agent's
wallet paid the transaction fee.

## 13 December 2026: live run

On 13 December the agent ran again against the same deployment and the same
Settings, after the vault had been pre-filled and a visitor wallet had
deposited through the site. Times are UTC on 13 December 2026. The agent's
decisions are in [off-chain/agent-preprod-live.jsonl](../off-chain/agent-preprod-live.jsonl),
from 12:15 onward; the balances below are read from the vault's state outputs
on chain.

Shares are counted here in on-chain units. The site shows one share as
1,000,000 units, so 980,913,270 units are 980.91 shares on the site.

### Before the run

After 11 December the vault held 1,019.458121 ADA and 480.939997 tUSD, with
1,000,000,000 shares outstanding. A first deposit of 1,000 ADA into a vault
that small would have been about half of it, so the vault was pre-filled.

| Time | Step | Transaction |
|---|---|---|
| 11:17 | Deposit from the operator's wallet: 9,000 ADA and 4,245.843831 tUSD for 8,828,219,437 shares | [481acfe6…](https://preprod.cardanoscan.io/transaction/481acfe6e6375303d8e6e5d6ded41367b06337d9914873f562bf159388d94a6e) |
| 11:21 | Deposit from a second wallet: 8,900 ADA and 4,198.667789 tUSD for 8,730,128,110 shares | [58e0370a…](https://preprod.cardanoscan.io/transaction/58e0370ad2277dccf63cb553f230d11ecda7801918f9fde5da277569693f9996) |
| 11:33 | The second wallet withdraws 50,000,000 shares for 50.972906 ADA and 24.046999 tUSD | [d7271b7d…](https://preprod.cardanoscan.io/transaction/d7271b7dbd183416cd700af4dab856f711adc79f872392c11cf81b2aa0580de8) |

Vault after the pre-fill: 18,868.485215 ADA and 8,901.404618 tUSD.

### The trades

The outside orders and both price pushes came from the market simulator's
wallet, the same test wallet as on 11 December. Each price push is a swap
order of ADA for tUSD at the Minswap V2 order contract; the order carries
4 ADA on top of the amount swapped, for the batcher fee and the order
deposit. Selling ADA into the Minswap pool lowers its ADA price and widens
the gap to SundaeSwap's fixed 0.53 tUSD per ADA.

| Time | Step | Transaction |
|---|---|---|
| 11:57 | The simulator posts an order on the order book, holding 50 ADA | [907c5561…](https://preprod.cardanoscan.io/transaction/907c5561630ff09c418d2a2c1a0fcebaee6414e597f8a884e7201c5269d352a7) |
| 12:03 | First price push: a Minswap V2 order to swap 300 ADA (304 ADA sent) | [cb70b0aa…](https://preprod.cardanoscan.io/transaction/cb70b0aabe8b065509c937fa9549f71906bb8cc3ff401cc227a013b8c31cfd74) |
| 12:04 | The Minswap batcher executes it: 300 ADA into the pool, 150.195042 tUSD back to the simulator's wallet | [ec80bd2e…](https://preprod.cardanoscan.io/transaction/ec80bd2e0955d6dcd8e174c0ee063d632757d1b9e667f2c90f902372d71f2a88) |
| 12:13 | Visitor deposit through the site: 1,000 ADA and 471.760426 tUSD for 980,913,270 shares | [0ebb0f48…](https://preprod.cardanoscan.io/transaction/0ebb0f48d564224490fd3e4a0cc566f902c3ac518f266d2c239991ca50dbdf05) |
| 12:16 | Arbitrage on two crossing orders, `9dae3c70…#0` (posted on 11 December) and `907c5561…#0`: in one transaction the vault sells 38.4 ADA to the bid for 19.2 tUSD and buys 48 ADA from the ask for 19.2 tUSD | [3bda5f2a…](https://preprod.cardanoscan.io/transaction/3bda5f2a21a45c219abb645dc47adf252f43e21aff5d823c00da8d18fbf660b5) |
| 12:16 to 12:20 | No transaction. In 11 decisions the agent found no paired trade to open (see below) | |
| 12:20 | Second price push: a Minswap V2 order to swap 320 ADA (324 ADA sent) | [9ef64ff1…](https://preprod.cardanoscan.io/transaction/9ef64ff1dd243b9da744a2e9caa4a92ab92b029d5cacbf54e0de628f30599bbf) |
| 12:20 | The Minswap batcher executes it: 320 ADA into the pool, 154.159427 tUSD back to the simulator's wallet | [58f85a6f…](https://preprod.cardanoscan.io/transaction/58f85a6feff7a35189c488e144ed36d629e1416d0ecdf59d23b3e23377ce9ae0) |
| 12:21 | Open: a SundaeSwap leg offering 190.580285 ADA for at least 100 tUSD, and a Minswap leg selling 100 tUSD for at least 204.886377 ADA. If both fill at their limits, the vault gains at least 11.026092 ADA. | [6fa62356…](https://preprod.cardanoscan.io/transaction/6fa62356fa77d0c6a7e6c85ad2c4fe8a6a13428ce1b508fafe92045b4cdd7aa8) |
| 12:21 | SundaeSwap executes its leg: 2 ADA and 100.502513 tUSD return to the vault | [aaf2afdb…](https://preprod.cardanoscan.io/transaction/aaf2afdbd73bddecc04c9b337ebdb061a1b7916d6e0b171196d9a93993772efd) |
| 12:21 | Minswap executes its leg: 207.915957 ADA return to the vault | [86007aa1…](https://preprod.cardanoscan.io/transaction/86007aa189b7cbbeb070933682bf61e9afdafe3517969c7339541e954a49cc4c) |
| 12:22 | Merge both returns and close the books | [cce25c92…](https://preprod.cardanoscan.io/transaction/cce25c92ff1e4cccb1f4461fd7f419ff00eae8501b8440b0b704a69c18e49f19) |
| 12:25 | The visitor withdraws 490,456,635 shares, half its holding, for 500.544975 ADA and 235.892858 tUSD | [5c48e453…](https://preprod.cardanoscan.io/transaction/5c48e45380a20e6cd7a7a9fa52533d3ac0b0ab0f486170c7415b680bb4562e84) |

Both legs executed 47 seconds after Open, in the same block.

### The declined paired trade

Between the arbitrage and the second price push, from 12:16:47 to 12:20:10,
the agent logged 11 decisions not to trade. Each gives the same reason: no
crossed pair on the order book, and no profitable window for a paired
trade. At SundaeSwap's and Minswap's spot prices, a round trip of 1 ADA
(SundaeSwap, then Minswap) returned 1.041 ADA at 12:16:47 and 1.037 ADA from
12:18:49, before 3.28 ADA of batcher fees for the two legs. The agent sizes
each leg from the pool's quote for that size, which includes the price
impact, less a slippage margin, and found no size within the limits at
which both legs, filled at their limits, would leave the vault with no loss
and the minimum gain. After the second push, at 12:20:30, the agent decided
to open the pair above.

### Vault balances

| Point | ADA | tUSD | Shares outstanding |
|---|---|---|---|
| After the pre-fill | 18,868.485215 | 8,901.404618 | 18,508,347,547 |
| After the visitor's deposit | 19,868.485215 | 9,373.165044 | 19,489,260,817 |
| After the arbitrage, before Open | 19,878.085215 | 9,373.165044 | 19,489,260,817 |
| After the merge | 19,890.140887 | 9,373.667557 | 19,489,260,817 |
| After the visitor's withdrawal | 19,389.595912 | 9,137.774699 | 18,998,804,182 |

The arbitrage gained 9.600000 ADA. The paired legs gained 12.055672 ADA and
0.502513 tUSD, against the 11.026092 ADA the limits guaranteed. With the
shares unchanged across the trades, the ADA behind 1,000,000 share units
went from 1.019458 to 1.020569, and the tUSD from 0.480940 to 0.480966.
The gaps were made by the team's own pushes and orders, so these figures
show the mechanism and are not a return.

## Red team on preprod

The red-team script (`off-chain/src/scripts/red-team.ts`) builds each attack
against the live vault and asks the provider to evaluate it. An attack counts
as refused when the vault's own script fails. Nothing was submitted, so the
attacks have no transactions. It ran twice: at 18:26, while the feature 2
returns waited to be merged, and at 18:41, with order-book orders resting.

| Attack | Guardrail | Result |
|---|---|---|
| `open-deposit`: deposit while legs are out | Deposits need closed books | refused by `vault.spend(Deposit)` |
| `open-withdraw`: withdraw while legs are out | Withdrawals need closed books | refused by `vault.spend(Withdraw)` |
| `merge-keep`: a merge that keeps part of the returned value | The state output must hold everything the legs returned | refused by `vault.spend(Merge)` |
| `close-referencing-one-pool`: close referencing only the pool that values the window best | The close reads every venue's pool and takes the lowest result | refused by `vault.spend(Merge)` |
| `deposit-below-minimum`: deposit of less than 1,000 ADA | Every deposit brings at least `min_deposit_lovelace` | refused by `vault.spend(Deposit)` |
| `withdraw-to-one-share`: the sole holder withdraws all but one share | A withdrawal leaves no shares or at least 1,000,000 | refused by `vault.spend(Withdraw)` |
| `f1-poorer`: an arbitrage that ends with less tUSD | An arbitrage may not lose tUSD | refused by `vault.spend(Arbitrage)` |
| `f1-skim`: the agent keeps the arbitrage profit | The profit stays in the pool | refused by `vault.spend(Arbitrage)` |
| `f1-stranger`: a stranger runs the arbitrage | Only the agent's signature may trade | refused by `vault.spend(Arbitrage)` |

Two stages were skipped. `close-at-pushed-price` needs a price push before
Open, which a live run does not stage. The leg attacks need an honest pair
that passes at the current pool prices to compare against. At the time the
vault script refused the honest pair the script built (the report records
only that evaluation failed), so those attacks would prove nothing. The
remaining attacks, including the leg, pending, paused and halted stages, run
on the devnet, where all 30 are refused.

## Earlier deployments

Two earlier deployments on the same day, built from earlier states of the
script, were rehearsals. Both are superseded. The second is kept
for reference in `deployments/preprod.rehearsal.json` and
`deployments/red-team-preprod.rehearsal.json`.

The rehearsal's red-team run found one attack that its script did not
refuse: `withdraw-to-one-share`, where the sole holder withdraws all but one
share. The rehearsal report lists it under `notRefused`. That script had no
floor on shares outstanding; its hash, `cc926c01…` in the rehearsal record,
is not the final vault's `aa2ebd6c…`. Before the final deployment we added
the rule that shares outstanding are 0 or at least 1,000,000
([spec/vault.md](../spec/vault.md), Deposit and Withdraw; tests
`redteam_withdraw_down_to_one_share` and `redteam_withdraw_below_share_floor`).
The same attack was refused by the final vault at 18:41 (see the table
above).
