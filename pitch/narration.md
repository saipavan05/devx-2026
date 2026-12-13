# Handoff Protocol: narration for the demo video

About 4 minutes 12 seconds, at about 145 words a minute, with short pauses
where the screen changes.

Each section gives its target start time, what is on screen, and the words
to say. The on-screen lines are directions for the recording and are not
spoken. The video moves between the deck, the frontend (run with `just
frontend`, reading the deployed vault on preprod) and the preprod
transactions on Cardanoscan.

Every figure below is in `docs/preprod.md`. Transaction links go to
`https://preprod.cardanoscan.io/transaction/<hash>`.

## 0:00 Opening

On screen: deck slides 1 to 3.

Handoff Protocol is a guarded vault on Cardano. A trading bot or an AI
model needs a pool of funds to be useful, and giving it a key means
trusting the code, the model and the key holder together. So we moved the
limits out of the agent and into the vault's script.

## 0:24 The vault on preprod

On screen: the frontend, first screen, with the headline "A trading agent
trades this vault. The Cardano script decides what it may do.", the vault
picture and the results of 11 December beside it.

Here is the vault on preprod. Depositors pool ADA and a test token, tUSD,
and the trades you will see ran on 11 December. The agent signs trades,
but every transaction must pass the script's limits, and the agent can move
money out of the vault only in orders that pay back to it. The agent is rule-based today,
and its decision step is one interface, so a language model could take its
place behind the same limits once that step is made asynchronous.

## 0:59 Feature 2, paired orders at two DEXes

On screen: the frontend, section "The last trades, step by step", tab
"Paired orders at two DEXes", press Replay; then
Cardanoscan for the Open transaction
`43fbfde700fc1469679d20b4ff888baf63fe30ba2447e9f8d7f4d784a5a462f1` and the
Merge transaction
`000ce748eaa5f21b194b0e875a4176394fa934fd9063f36698bc690327f5af92`.

The paired orders ran first. Minswap and SundaeSwap fill orders through
batchers, so a trade there is not atomic. The agent placed one limit order
at each, and the script checked that the vault loses nothing if both fill
at their limits. Both came back within about a minute, the books closed
with a loss of zero, and the vault gained 7.86 ADA and 0.50 tUSD.

The market on preprod is our own. We minted tUSD and created both pools,
and SundaeSwap's price is fixed at 0.53 tUSD per ADA. That fixed price
makes the gap the agent traded, so this run shows the guardrails working,
not a market opportunity.

## 1:47 Feature 1, an order-book arbitrage

On screen: the same section, tab "Arbitrage in one transaction"; then
Cardanoscan
for `142ca99b0d7943d76796344cd7b4c76a89e838973dc8137ec06f2aa62824c951`.

The other feature is an order-book arbitrage. When two outside orders
cross, the agent takes both in one transaction, and the script checks that
the vault ends with no less of either asset and with a minimum profit.
Here the vault sold 38.4 ADA to a bid and bought 48 ADA from an ask, for
19.2 tUSD each way, and kept 9.6 ADA. The two crossing orders were posted
by our own market simulator, from a second test wallet.

## 2:22 What the agent cannot do

On screen: the frontend, section "What the agent cannot do".

Now let us look at the limits, which the script reads from Settings on
chain. Trading stops once a day's losses pass 10 ADA, about one percent of
the vault's ADA, until the period ends. At most 200 ADA and 100 tUSD can be out
in orders, and every order pays back only to the vault. The operator
changes these values by a proposal and then an apply step, and here the
delay between the two is zero. On this preprod demo one test key plays
agent, operator and fee recipient. The script still enforces every limit
on every trade, and separate keys and a real wait come before mainnet.

## 3:09 Try to break it

On screen: the frontend, section "Try to break it"; replay one attempt.

Then we tried to break it. We ran nine of our attacks against the final
deployed vault, such as a stranger running the arbitrage or the agent keeping
the profit, and the vault script refused all nine. They were evaluated, not
submitted, so they have no transactions. A rehearsal vault before it let
one attack through, and the final script refuses that attack. On the local
devnet, all thirty of our attacks are refused through a full life cycle of
the vault.

## 3:45 What a depositor sees

On screen: the frontend, section "If you deposit".

For a depositor, deposits and withdrawals are in kind, and withdrawals
stay open during a pause.

## 3:54 Close

On screen: deck slide 10, then slide 11.

So you have seen two trades on preprod and nine attacks refused by the
same script. Handoff Protocol is still a prototype. It has not been
audited, and before mainnet it also needs price protection beyond spot
prices.
