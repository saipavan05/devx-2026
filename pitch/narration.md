# Handoff Protocol: narration for the demo video

589 words, about 4 minutes 4 seconds at 145 words a minute, and about
4 minutes 25 seconds with a two-second pause between parts. The start times
below include those pauses.

The video is the deck with this narration as the voice-over, cutting to
screen clips. Each section gives its target start time, what is on screen,
and the words to say. The on-screen lines are directions for the edit and
are not spoken. The live take of 13 December (take-main.mp4) can be sped up
or trimmed so that each part lines up with its words, and the words follow
the take in its own order.

For the voice, say "tUSD" as "tee U S D" and "Eternl" as "eternal". The
script and any subtitles keep the written forms.

All figures and transactions are in `docs/preprod.md`: the section on
11 December, and the section "13 December 2026: live run". The agent's
decisions are in `off-chain/agent-preprod-live.jsonl`. Transaction links go
to `https://preprod.cardanoscan.io/transaction/<hash>`.

## 0:00 The idea in one line

On screen: deck slide 1, then hero-live.mp4.

Handoff Protocol is a vault on Cardano. A trading agent trades the deposits
in the vault, and the vault's script keeps every trade within guardrails.

## 0:12 The problem

On screen: deck slide 2.

Today, a bot or an AI model that trades a pool of funds needs a key to the
money, so the depositors have to trust the code, the model and whoever
holds the key. We moved the limits out of the agent and into the vault's
script.

## 0:33 How it works

On screen: deck slide 3, then hero-replay.mp4.

You deposit ADA and a test token called tUSD, and receive shares of the
pool. The agent proposes a trade at a DEX or on our order book. The vault
script checks it against the limits written on chain, and refuses anything
that breaks one. Then the trade settles, and any gain stays in the vault.

## 0:58 Two runs on preprod

On screen: deck slide 4 for the first sentence only, then take-main.mp4,
from connecting the wallet to the deposit.

We first traded on preprod on the eleventh of December. On the thirteenth
we ran the vault live. A test wallet connects through Eternl, deposits
1,000 ADA with the matching tUSD, and receives 980.91 shares, about five
percent of the vault.

## 1:17 The live trades

On screen: take-main.mp4, the live trades on the ring; then take-scan.mp4,
the Cardanoscan pages of the paired trade; then deck slide 5 from "Both
batchers fill", held through the next part.

First the agent takes two crossing orders from our simulator, and the vault
gains 9.6 ADA. Next it opens a pair of orders with about 190 ADA, buying
tUSD at SundaeSwap and selling it at Minswap. These are the real SundaeSwap
and Minswap V2 order contracts on preprod, and if both orders fill at their
limits, the vault gains at least 11 ADA. Both batchers fill within about a
minute, and at the settle the vault has gained 12.06 ADA and half a tUSD.

## 1:54 How the price gap was made

On screen: deck slide 5, held.

We made that market ourselves. We minted tUSD, created both pools, and
opened this price gap by selling 300 ADA and then 320 ADA more into our
Minswap pool. After the first sale the agent took the crossing orders but
declined a paired trade, because the gap was then too small to cover the
batcher fees and the price impact.

## 2:21 The guardrails

On screen: deck slide 6, with the three rules spoken highlighted in turn
(the loss stop, the caps on orders out, every order pays back only to the
vault), then slide 7.

Whatever the agent decides, the vault script holds it to the limits.
Trading stops once a day's losses pass 10 ADA, at most 200 ADA and 100 tUSD
can be out in orders, and every order pays back only to the vault. The
script refused all nine attacks we ran on the deployed vault.

## 2:45 Why it helps both sides

On screen: deck slide 8.

The trading helps the market as well. The agent buys ADA where it is cheap
and sells it where it is dear, so the two prices move closer, and waiting
orders get filled. Over the two live trades the ADA in one share went from
1.0195 to 1.0206. Since we made the gaps, that figure shows how the vault
works, not a return.

## 3:13 A depositor's view

On screen: take-main.mp4, the withdrawal and its Cardanoscan page; then
take-eternl.mp4, Eternl's history; then take-main.mp4, Your position, or
deck slide 9.

Back to our depositor. The wallet withdraws half its shares for about
500 ADA and 236 tUSD, and the withdrawal shows on Cardanoscan and in
Eternl, leaving 490.46 shares. Withdrawals pause only while orders are out,
and open again at the settle.

## 3:32 Where it stands, and what comes next

On screen: deck slide 10.

Handoff Protocol is still a prototype. The vault has not been audited, the
agent is rule-based, and on this demo one test key plays agent, operator
and fee recipient, so that key could also change the limits. Next comes a
funding phase, with no trading until a vault reaches its target size. A
first 1,000 ADA deposit would have been 49.5 percent of our small vault, so
we pre-filled it for this run. After that come an AI model behind the same
guardrails, separate keys and an audit.

## 4:11 Close

On screen: deck slide 11, then slide 1.

So you have seen a deposit, two live trades within the guardrails, one
trade the agent declined, and a withdrawal. The link to the repository is
in our submission.
