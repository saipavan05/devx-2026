# Decisions

Design decisions and the reasons for them, newest last.

## 2026-12-10

1. **Toolchain.** Aiken 1.1.24 (as the project template pins), just 1.59, Yaci
   DevKit 0.12, cardano-init 0.6.1.
2. **Order markers instead of out-refs.** Partial fills recreate an order
   UTxO, so its out-ref changes on every fill. Each order therefore carries a
   marker token minted by the vault policy.
3. **Venue rules are ContractsLibrary `DataCheck`s in Settings.** `venues` is
   `Pairs<Credential, Venue>`. Each `Venue` holds a `DataCheck` for the order
   datum and the fields its adapter needs. Approving a new order address is a
   Settings change, not a new vault script.
4. **Loss budget: library period rule, own state.** The library's
   `lovelace_spending_period_limit_logic.validate_withdraw` reads its state
   from the smart-wallet datum's `spenders` map, which the vault does not
   have. The vault keeps `period_end` and `period_loss` in its own datum and
   applies the same fixed `[start, end)` period rule. It charges the loss of
   each window when the books close, and a loss above `max_loss_per_period`
   halts `Open` and `Arbitrage` until the period ends.
5. **Who pays the transaction fee.** The vault never pays it. `Arbitrage`
   must leave the pool with no less of either asset, `Open` moves value only
   into legs, and `Merge`, `Cancel`, `Deposit`, `Withdraw` and `ChargeFees`
   cannot reduce the pool beyond their own rules, so the caller's wallet pays.
6. **Performance fee measure.** Without an oracle, growth is measured as
   `isqrt(A * U) / S`, the geometric mean of the reserves per share. It rises
   with spread capture and is neutral to in-ratio deposits and withdrawals.
   It is a simplification: it does not measure value at a market price.
7. **Withdrawals stay open while paused.** `Withdraw`, `Merge`, `Cancel` and
   `ChargeFees` work while `paused` is set. Pausing stops the agent and new
   deposits, never the depositors.
8. **A withdrawal window after every close.** An agent that could close the
   books and open new legs in the same block would never leave a moment with
   no legs out, and depositors could never withdraw. So after each close
   `Open` is refused until `upper_bound + withdraw_window_ms`, and the closing
   transaction's validity range is capped at 15 minutes.
9. **Clean state value.** The state UTxO may hold only ADA, tUSD and the
   thread NFT, and a leg only ADA, tUSD and its ORD marker, so junk tokens
   cannot bloat them.
10. **No free fee-clock resets.** `ChargeFees` with zero shares is
    refused.
11. **Settings output holds 12 ADA.** The library's default minimum (1.5 ADA)
    is too small for the `VaultSettings` record and a pending proposal of the
    same size.
12. **The state keeps 2 ADA.** A withdrawal of every share leaves the state
    UTxO its minimum lovelace; the validator allows taking less than the
    pro-rata part.

## 2026-12-11

13. **Strategy: arbitrage, not market-making.** It is the simplest,
    lowest-risk strategy. The product is the guardrails.
14. **Two features.** (a) Atomic arbitrage on order books: the vault takes
    two outside orders in one transaction and must end with no less of each
    asset. This shows what atomic settlement makes possible. (b) Real DEXes
    as they are today, Minswap V2 and SundaeSwap, which execute through
    batchers. These are not atomic, so the claim for this feature is low risk,
    with trading stopped once losses pass the loss budget, not risk-free. Both
    accept orders that name a script as canceller and receiver, so the vault
    can place and cancel them.
    The project's own order book is not a venue the vault quotes on; the vault only
    takes orders that others post there.
15. **Splash and Genius Yield are not used.** To our knowledge Splash allows
    direct swaps, but it was exploited in
    September 2026 and is shrinking. To our knowledge Genius Yield is no
    longer active.
16. **Book-keeping for DEX orders is by count, not by matching.** `Open`
    mints one ORD marker into each leg and `Merge` or `Cancel` burns it when
    the leg's return (fill or refund) is merged back. The vault keeps
    `pending`, the number of legs placed less the number returned. A Minswap
    leg carries an expiry no later than the window's end. A SundaeSwap datum
    has no expiry, so the window is enforced through `Cancel`, which anyone
    may use after `window_end`. The books therefore close within minutes
    rather than at the end of the day, and price run-off is limited. When
    `pending` reaches zero the same transaction closes the books: the result
    is valued at the window's reference price and charged to the period's loss
    budget. A fill on one side only is counted in that result.
17. **Paired limit orders.** `Open` requires at least two legs and that, if
    every leg fills at its own limit, neither asset ends lower and one gains
    at least its minimum profit. With batchers the guardrails bound the
    damage instead of preventing it: caps on value in legs and on each batcher
    fee, the loss budget and the window length carry the weight.
18. **SundaeSwap is a venue.** A SundaeSwap order names the vault script as
    its owner and is cancelled through the vault's withdraw path, with the
    vault's stake credential registered. On preprod a vault opened two
    SundaeSwap legs and cancelled them in one transaction
    (`0415eb33d186e4d2d4672be2fe9cb6630a7c709e0a02ff8453221609805880c3`): both
    legs spent, both markers burned, all value back in the state. Partial
    fills and other SundaeSwap edge cases are listed as limitations.
19. **Prices come from the venues' pools.** `Open` reads each leg's pool as a
    reference input and refuses a limit more than 3 % from what the pool pays
    for that size. The close reads every venue's pool again and values the
    window at the lowest result over those prices and the one recorded at
    `Open`, so a price pushed just before `Open` cannot hide a loss. The
    limits the agent chooses no longer set the price.
20. **Two legs, no tip, short windows.** A window holds at most two legs.
    The agent cancels expired legs itself and pays that transaction's fee,
    so a leg's cancel tip must be zero. `Open` is valid for at most 15
    minutes and the window is counted from its lower bound.
21. **Minimum deposit, no performance fee.** Every deposit brings at least
    1 000 ADA and the first one mints one share per lovelace, so a dust
    first deposit cannot set a coarse share price. The performance fee and its
    high-water mark are gone: measuring growth in kind without an oracle could
    charge a fee after a loss. The management fee stays.
22. **A floor on shares outstanding.** A sole holder could withdraw down to
    one share and then raise that share's price with a donation merged into
    the vault, so that later deposits round down to few shares. A review of
    the script found this, and the red-team run on the rehearsal deployment
    showed it on preprod: that script accepted `withdraw-to-one-share`.
    `Deposit` and `Withdraw` now leave shares outstanding at 0 or at least
    1 000 000, and the final vault refused the same attack.
