# Design decisions and limitations

This page records the main design decisions behind the Handoff Protocol
vault and the reasons for them, what the vault does not yet do, and what we
would change before any use with real funds. The rules themselves are in
[spec/vault.md](../spec/vault.md); the dated decision log is in
[spec/decisions.md](../spec/decisions.md).

## Key decisions

**The script enforces the limits, not the agent.** The agent signs trades,
but the vault validator checks each one against a governed Settings record.
We chose this so that anyone can read what the agent may and may not do, and
so that a faulty agent or a stolen agent key is bounded by the same rules as
an honest one. The guarantee is about damage, not profit: the agent can still
trade badly within its limits.

**Arbitrage, not market-making.** We chose arbitrage because it is the
simplest and lowest-risk strategy for a prototype. The product is the set of
guardrails, not the strategy.

**Two features, because the venues differ.** On an order book the vault can
take two crossing orders in one transaction and check that it ends with no
less of either asset, so feature 1 cannot lose. Minswap V2 and SundaeSwap
execute through batchers, so feature 2 is not atomic. We describe it as low
risk, with trading stopped once a period's losses pass the loss budget, not
as risk-free.

**No outside price oracle.** Prices are read from the venues' own pool UTxOs,
given as reference inputs. This keeps the prototype free of an oracle
dependency. The cost is that spot prices from a shallow pool can be pushed;
the limitations below describe how far.

**A price band against what the pool would pay.** Each leg's limit must lie
within `max_price_deviation_bps` (3 % on preprod) of the pool's output for an
order of that leg's size, after the pool fee. We used the output for the size
rather than the bare reserve price because, without it, honest legs were
refused.

**The close takes the lowest valuation.** When the books close, the window is
valued at the price recorded at Open and at every venue's pool price at the
close, and the lowest result counts. Every venue's pool must be referenced,
so the closer cannot choose the pool that values the window best. This blocks
a price push made only before Open or only before the close.

**Markers, not order references.** Each leg carries one `ORD` token minted by
the vault. A partial fill recreates an order UTxO with a new reference, so
matching orders by reference would break; counting markers does not. The
number of markers outstanding is the number of legs still out.

**Venue rules live in Settings.** Approved venues are stored in Settings as
library `DataCheck` rules on the order datum, plus the vault's own adapter
for each venue. Adding a venue is a governed Settings change, not a new vault
script.

**Small, fixed exposure per window.** At most two legs per window, a cap on
value in legs, a cap on each batcher fee, and a cancel tip of zero. Batcher
fees count as loss at the close.

**No write-off path.** An order on a smart-contract DEX is either still out
or can be cancelled. We therefore did not add a way to write off a leg.

**Depositors first.** Withdrawals stay open while the vault is paused. After
every close there is a withdrawal window before the next Open, and closing
transactions are valid for at most 15 minutes, so nobody can push that window
far ahead. Every deposit brings at least 1,000 ADA, the first deposit mints
one share per lovelace, and shares outstanding are either 0 or at least
1,000,000. Together these limit first-depositor games with the share price.

**Management fee only.** An earlier revision had a performance fee measured
on the pool's reserves. A review showed that rebalancing could earn that fee
even after a loss, so we removed it and kept a time-based management fee.

**SundaeSwap as a second venue.** A SundaeSwap order names the vault script
as its owner, so the vault cancels it through its own withdraw purpose, with
the vault's stake credential registered. We checked this on preprod before
relying on it: a vault opened two SundaeSwap legs and cancelled both in one
transaction
([0415eb33…](https://preprod.cardanoscan.io/transaction/0415eb33d186e4d2d4672be2fe9cb6630a7c709e0a02ff8453221609805880c3)).

**Reference scripts.** With the vault script attached inline, an arbitrage
transaction was larger than the 16,384-byte limit. The devnet run and the
preprod deployment therefore publish the vault and order-book scripts as
reference scripts.

## Known limitations

### The guardrails

- **The agent can trade badly within its limits.** The vault stops trading
  once a period's losses pass the budget and stops theft; it does not
  guarantee a profit.
- **The loss budget is a stop, not a cap.** A loss is booked when the books
  close, so the window that crosses the budget books its whole loss, up to
  the exposure caps (200 ADA and 100 tUSD on preprod, against a 10 ADA
  budget). Trading then halts to the period's end.
- **A double price push.** Prices are pool spot prices. An agent that pushes
  a shallow pool both before Open and again before its own close gets both
  valuations at the pushed price and can hide part of a window's loss. The
  cost is the pool fees on two round trips. An oracle or a pool-depth check
  would close this.
- **The SundaeSwap price is a Settings constant.** A SundaeSwap v4 pool does
  not keep its curve in its datum, to our knowledge, so the vault values a
  SundaeSwap venue at `price_num / price_den` from Settings rather than from
  the pool's state. A constant far from the market makes closes more
  conservative (a larger loss), not more lenient, because the lowest result
  counts.
- **A stranger can force a halt.** After the window end anyone may close the
  books. A stranger who pushes a pool for one block and closes then can book
  a spurious loss and halt trading to the period's end. No funds are lost;
  the agent avoids this by closing first.
- **A period boundary.** A loss charged just across a period boundary lets
  the agent lose up to two budgets around it. We kept a fixed period as the
  simplest rule.
- **A leg may not fill.** The band uses the pool's state at Open, and the
  pool can move before the batcher executes.
- **A leg's stake part is not pinned.** A leg's address is the venue's
  payment credential with any stake credential, so the agent may delegate a
  leg's ADA while it is out. With windows of minutes the rewards are
  negligible.
- **SundaeSwap edge cases.** Partial fills and other SundaeSwap v4 edge cases
  were not explored beyond the cancel test on preprod. Receiver datums and
  SundaeSwap's config are not pinned beyond what the venue rule checks, so a
  lax venue rule could lock a return.
- **Unmarked orders and junk tokens.** A vault-owned DEX order that carries
  no `ORD` can be spent in a state transaction; the pinned receiver and
  canceller limit the harm. A return that carries tokens other than ADA and
  tUSD is not handled on chain, because the state may hold only ADA, tUSD
  and the thread token.
- **Settings are only partly checked.** The vault refuses Settings with a
  non-positive period, a negative loss budget, a band above 10 %, fewer than
  two legs per window or a non-positive SundaeSwap price. It does not check
  an empty venue list, a negative `withdraw_window_ms`, a SundaeSwap fee above
  100 %, or `min_deposit_lovelace`. These need governance to set, and the
  closing `Cancel` or `Merge` still needs valid Settings, so under bad
  Settings the last leg and every withdrawal wait for a repair.
- **Settings and venue pools at the close.** A venue pool that stops
  existing, or a venue added while a window is open, blocks the close until
  Settings are repaired. The close reads the venue list current at the close,
  so an Apply in the middle of a window changes which pools value it. Storing
  the pool set in the window at Open would remove this.
- **Pools are found by their token.** The vault finds a pool by its NFT, not
  its address. This is safe while only the venue's factory mints that NFT and
  the pool script keeps it, as to our knowledge holds for Minswap V2 and
  SundaeSwap.

### Depositors and liveness

- **State contention.** Anyone can occupy the state UTxO by merging a stray
  of about 1 ADA per block, which can delay withdrawals. Each such spend
  donates the stray to the vault. A withdrawal queue is the structural fix.
- **One marker that never returns blocks withdrawals.** There is no
  write-off, so the books stay open until every leg returns or is cancelled.
- **Coarse share price residue.** A sole holder can still raise the share
  price by donating to the vault and merging the donation. With at least
  1,000,000 shares outstanding, making one share worth 1,000 ADA takes about
  10^9 ADA in the vault. A deposit can still round down by up to one share.
  A first deposit or a merged stray can also leave the vault holding a single
  tUSD unit, after which the tUSD bound moves in coarse steps and every later
  depositor must bring tUSD (the frontend rounds the tUSD amount up).
- **Management fee timing.** The fee is not settled on Deposit or Withdraw,
  so a new depositor pays for time before entering and a leaver escapes it.
- **The last withdrawer leaves 2 ADA**, because the ledger keeps a minimum in
  every UTxO.
- **No funding phase yet.** The agent may trade as soon as the vault holds a
  first deposit. In a small vault one depositor can hold most of the shares,
  and the per-trade caps, which follow the vault's size, allow only trades too
  small to cover the batcher fees. Shares are still priced fairly: each
  deposit buys at the vault's current value per share. When the preprod vault
  held about 1,019 ADA, a 1,000 ADA deposit would have bought 49.5% of it. On
  13 Dec 2026 the team filled it with deposits to about 18,870 ADA, so that a
  visitor's 1,000 ADA deposit is about 5% of it. After the live run the team
  withdrew about 4,000 ADA of its own shares (tx `905e4aaa…`), leaving about
  15,390 ADA, so that deposits fit under the 20,000 ADA cap.
- **Smaller points.** `Init` bounds the fee clock's start by its validity
  range but not that range's width, so the operator can start the clock in
  the past. The withdraw purpose passes under any state redeemer, not only
  `Cancel`. A window may be opened with its end already passed, which only
  makes its legs cancellable at once.

### Testing and the demonstration

- **The red-team oracle does not identify the rule.** An attack counts as
  refused when the vault's own script fails evaluation. The report does not
  check which rule failed, and a few attacks change more than one thing.
- **The agent is rule-based.** The strategy in the repository is
  deterministic. Its decision step is one interface (`Strategy.decide`); no
  language model is connected to it yet. The call is synchronous today, so a
  model behind it would need an asynchronous version of the interface.
- **The preprod market is ours.** We minted the test token tUSD and created
  and deepened the Minswap V2 and SundaeSwap ADA/tUSD pools used on preprod.
  The SundaeSwap pool uses a constant-sum curve fixed at 0.53 tUSD per ADA,
  while the Minswap pool stood at about 0.44 after deepening and about 0.48
  at the final run. That difference is the gap the agent traded. The outside
  orders on the order book were posted by our own market simulator from a
  second test wallet. The preprod results show that the guardrails and the
  transactions work; they are not evidence of a market opportunity.
- **"Timelocked" is not claimed for preprod.** Settings change by Propose and
  then Apply, but the apply delay on the preprod deployment is 0, so a change
  can be applied as soon as it is proposed. The operator key is a single key. On the preprod demo that key is also the agent's key and the fee recipient: one test key plays all three roles, so whoever holds it could change the limits at once. The script still checks every trade against the limits in force; separate agent and operator keys and a real wait are part of the path to mainnet.
- **SundaeSwap is not on the devnet.** The devnet suite runs feature 2
  with two private Minswap V2 pools as its two venues. SundaeSwap legs are
  covered by the Aiken tests, the preprod cancel test and the preprod
  feature 2 run only.
- **Not audited.** The vault has not been audited, and the contracts-library
  it uses is pre-release and not audited.

## Path to mainnet

We would make the following changes before the vault holds real funds.

1. An independent audit of the vault, the order book and the parts of the
   contracts-library they rely on.
2. A real timelock: a non-zero Settings apply delay long enough for
   depositors to leave before a change takes effect.
3. A multisig operator key for Settings, separate from the agent's key and the fee recipient, in place of the one test key used on preprod.
4. Price protection beyond spot prices, such as an oracle or a pool-depth
   check, to close the double-push and stranger-halt cases.
5. Range checks on every Settings value when a change is proposed, and the
   venue pool set stored in the window at Open.
6. A withdrawal queue that Open must serve first, and epoch-based deposits
   and withdrawals, to remove state contention and fee-timing effects.
7. SundaeSwap hardening: partial-fill handling and fuller pinning of the
   order datum.
8. A red-team oracle that matches the failing rule, with one change per
   attack.
9. A funding phase. A new vault takes deposits and withdrawals but refuses
   every trade until it holds a target amount (`min_trading_lovelace`) by a
   deadline; if the target is not met, the vault never trades and every
   depositor withdraws in full. It is one more guardrail in the vault script,
   checked on Open and Arbitrage like the others.
10. A language-model agent behind the same on-chain guardrails, implementing
   the `Strategy` interface made asynchronous, so that a wrong decision by
   the model is bounded exactly as a wrong decision by the rule-based agent
   is today.
