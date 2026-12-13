# Handoff Protocol: narration for the demo video

945 words, about 6 minutes 16 seconds with the pauses between parts. The
start times below include those pauses.

The video is the deck with this narration as the voice-over, cutting to
screen clips. Each section gives its start time, what is on screen, and the
words said. The on-screen lines are directions for the edit and are not
spoken. The live take of 13 December (take-main.mp4) is sped up or trimmed so
that each part lines up with its words.

For the voice, say "tUSD" as "tee U S D" and "Eternl" as "eternal". All
amounts on preprod are test tokens: the voice says "test ADA", and the deck
writes tADA.

All figures and transactions are in `docs/preprod.md`, in the section
"13 December 2026: live run". The agent's decisions are in
`off-chain/agent-preprod-live.jsonl`. Transaction links go to
`https://preprod.cardanoscan.io/transaction/<hash>`.

## 0:00 The idea in one line

On screen: deck slide 1, then hero-replay-13dec-ring.mp4.

Handoff Protocol is a vault on Cardano's preprod test network. A trading
agent trades the money in the vault, and the vault's own script keeps every
trade within set limits.

## 0:13 The problem

On screen: deck slide 2.

Today, if a bot or an AI model trades a pool of funds, it needs a key to the
money. So the people who deposit have to trust the code, the model, and
whoever holds the key. We moved the limits out of the agent and into the
vault's script.

## 0:31 How it works, and why it matters

On screen: deck slide 3, then hero-replay-13dec-ring.mp4; deck slide 4 for why it
matters.

You deposit test ADA and a test token called tUSD on preprod, and you get
shares of the pool. The agent then proposes a trade, either at a DEX or on
our own order book. The vault script checks the trade against the limits
written on chain, and refuses anything that breaks one. Then the trade
settles, and any gain stays in the vault. So why does this matter? Most
people who hold ADA will never run an arbitrage desk. They don't have the
bots, or the hours to watch prices across every DEX, or enough money in the
right place at the right moment. With a vault like this, holders pool their
funds and an agent trades for all of them, and nobody hands over their
money. The agent can trade the pool, but it can never take it. Every order
pays back to the vault, the orders it has out at once are capped in size,
and if a day's losses pass the limit, trading simply stops. That's good for
Cardano too. Pooled money trading across the DEXs keeps their prices in
line, and fills orders that would otherwise sit and wait. It's the work a
market maker does, done here by many holders together, and that makes
Cardano's markets a better place to trade.

## 1:52 How we designed it, and the live run

On screen: deck slide 5; deck slide 6 for "On the thirteenth"; then take-main.mp4,
from connecting the wallet to the deposit.

Here is how we designed it. The pool lives at one script address. When you
deposit, the vault mints shares that record your part of it, and you can
burn them for your part back whenever no trade is open. The strategy is one
function inside the agent. Today it follows fixed rules, and the same slot
can hold an AI model, behind the same limits. We tested the vault on a local
devnet and against nine attacks, and deployed it to preprod. On the
thirteenth of December, we ran it live. Here a test wallet connects through
Eternl and deposits one thousand test ADA, with the matching tUSD. In return
it gets about nine hundred and eighty-one shares, which is about five
percent of the vault.

## 2:42 The live trades

On screen: take-main.mp4, the live trades on the ring; then deck slide 6.

First, the agent takes two crossing orders from our simulator, and the vault
gains almost ten test ADA. Next, it opens a pair of orders with about a
hundred and ninety test ADA. It buys tUSD at SundaeSwap, and sells it at
Minswap. These are the real order contracts on preprod. If both orders fill
at their limits, the vault gains at least eleven test ADA. Both fill within
about a minute, and at the settle the vault is up about twelve test ADA,
plus half a tUSD.

## 3:19 How the price gap was made

On screen: deck slide 6, then take-scan.mp4, the Cardanoscan pages of the paired
trade.

We made that market ourselves. We minted tUSD, created both pools, and sold
about six hundred test ADA into our Minswap pool, in two sales, to open the
price gap. After the first sale, the agent took the crossing orders but
declined a paired trade, because the gap was too small to cover the batcher
fees and the price impact.

## 3:44 The guardrails

On screen: deck slide 7, then slide 8.

Whatever the agent decides, the vault script holds it to the limits. Trading
stops once a day's losses pass ten test ADA. At most two hundred test ADA
and a hundred tUSD can be out in orders. And every order pays back only to
the vault. We ran nine attacks on the deployed vault, and the script refused
all of them.

## 4:11 Why it helps both sides

On screen: deck slide 9.

The trading helps the market as well. The agent buys ADA where it is cheap
and sells it where it is dear, so the two prices move closer, and waiting
orders get filled. Over the two live trades, the test ADA in one share went
up by about a tenth of a percent. Since we made the gaps ourselves, that
shows how the vault works, not a return.

## 4:35 A depositor's view

On screen: take-main.mp4, the withdrawal, Cardanoscan and Eternl; then deck slide 10.

Back to our depositor. The wallet withdraws half its shares, which gives
about five hundred test ADA and about two hundred and thirty-six tUSD. The
withdrawal shows on Cardanoscan and in Eternl, and about four hundred and
ninety shares are left. Withdrawals pause only while orders are out, and
open again at the settle.

## 5:01 How it pays its way, where it stands, and what comes next

On screen: deck slide 11 for the business model, then slide 12.

The vault pays its way. The operator earns a management fee of two percent a
year, paid in new shares, so it gains only when the pool grows. And the
agent trades only when a trade clears its fees with a profit to spare;
otherwise, as you saw, it waits. Handoff Protocol is still a prototype. The
vault has not been audited, and the agent is rule-based. On this demo, one
test key plays agent, operator and fee recipient, so that key could also
change the limits. Next comes a funding phase, with no trading until a vault
reaches its target size. A first deposit of a thousand test ADA would have
been nearly half of our small vault, so we pre-filled it for this run. After
that come an AI model behind the same guardrails, separate keys, and an
audit.

## 5:57 Close

On screen: deck slide 13, then slide 1.

So you have seen a deposit, two live trades within the guardrails, one trade
the agent declined, and a withdrawal. Holders pool their funds, an agent
trades for them, and the script makes sure it can never take the money. The
link to the repository is in our submission.
