// The trade film's beats: the same cycle the replay reads (run record, or the
// chain once read), cut into short scenes. Every figure is formatted from the
// Cycle; nothing here is a number of its own.
import { signed, units } from "../ui/format";
import type { Cycle, Value } from "./cycle";

export type Node = "vault" | "sundae" | "minswap" | "book";
export type Flow = { from: Node; to: Node; asset: "ada" | "usd"; amount: bigint };
export type Fig = { text: string; tone: "ada" | "usd" | "gain" | "plain" };
export type FilmLink = { label: string; hash: string; block?: number };

export type Beat = {
  id: string;
  trade: 1 | 2;
  caption: string;
  /** A second short line, used for the simulator disclosure. */
  tag?: string;
  figs: Fig[];
  links: FilmLink[];
  /** The vault's holdings shown at the start and the end of the beat. */
  from: Value;
  to: Value;
  agent: boolean;
  gate: "idle" | "check" | "ok";
  venues: "dex" | "book";
  flows: Flow[];
};

const diff = (a: Value, b: Value): Value => ({ lovelace: b.lovelace - a.lovelace, token: b.token - a.token });
const ada = (v: bigint): Fig => ({ text: `${units(v)} ADA`, tone: "ada" });
const usd = (v: bigint): Fig => ({ text: `${units(v)} tUSD`, tone: "usd" });
/** Price in tUSD per ADA, exact to two places through the shared formatter. */
const price = (f: { ada: bigint; usd: bigint }) => units((f.usd * 1_000_000n) / f.ada);

export function filmBeats(c: Cycle): Beat[] {
  const v = c.vault;
  const d = c.open;
  const sLeg = d?.legs.find((g) => g.venue === "sundae") ?? null;
  const mLeg = d?.legs.find((g) => g.venue === "minswap") ?? null;
  const out = diff(v.during, v.beforeF2);
  const back = diff(v.during, v.afterF2);
  const res1 = diff(v.beforeF2, v.afterF2);
  const res2 = diff(v.afterF2, v.afterF1);
  const sell = c.fills.find((f) => f.side === "sellAda") ?? null;
  const buy = c.fills.find((f) => f.side === "buyAda") ?? null;
  const open: FilmLink = { label: "Open", ...c.tx.open };
  const arb: FilmLink = { label: "Arbitrage", ...c.tx.arbitrage };
  // Per venue when the chain was read; the run record has only the vault's totals.
  const perVenue = !!(c.legs.sundae && c.legs.minswap);
  const paid = !!(c.returned.sundae && c.returned.minswap);

  const beats: Beat[] = [
    {
      id: "vault",
      trade: 1,
      caption: "The vault before the trade",
      figs: [ada(v.beforeF2.lovelace), usd(v.beforeF2.token)],
      links: [{ label: "Vault state", ...c.tx.before }],
      from: v.beforeF2,
      to: v.beforeF2,
      agent: false,
      gate: "idle",
      venues: "dex",
      flows: [],
    },
    {
      id: "propose",
      trade: 1,
      caption: "The agent proposes two orders",
      figs: [
        ...(sLeg ? [{ text: `SundaeSwap: ${units(sLeg.offer)} ADA in`, tone: "ada" as const }] : []),
        ...(mLeg ? [{ text: `Minswap V2: ${units(mLeg.offer)} tUSD in`, tone: "usd" as const }] : []),
      ],
      links: [open],
      from: v.beforeF2,
      to: v.beforeF2,
      agent: true,
      gate: "idle",
      venues: "dex",
      flows: [],
    },
    {
      id: "check",
      trade: 1,
      caption: "The script checks every limit",
      figs: [{ text: "Accepted", tone: "gain" }, ...(d?.guaranteed ? [{ text: `At least ${signed(d.guaranteed.ada)} ADA if both fill`, tone: "plain" as const }] : [])],
      links: [open],
      from: v.beforeF2,
      to: v.beforeF2,
      agent: true,
      gate: "check",
      venues: "dex",
      flows: [],
    },
    {
      id: "out",
      trade: 1,
      caption: "Value flows out to two DEXes",
      figs: perVenue
        ? [
            { text: `SundaeSwap ${units(c.legs.sundae!.lovelace)} ADA`, tone: "ada" },
            { text: `Minswap ${units(c.legs.minswap!.token)} tUSD`, tone: "usd" },
          ]
        : [ada(out.lovelace), usd(out.token)],
      links: [open],
      from: v.beforeF2,
      to: v.during,
      agent: false,
      gate: "ok",
      venues: "dex",
      flows: [
        { from: "vault", to: "sundae", asset: "ada", amount: c.legs.sundae?.lovelace ?? out.lovelace },
        { from: "vault", to: "minswap", asset: "usd", amount: c.legs.minswap?.token ?? out.token },
      ],
    },
    {
      id: "fill",
      trade: 1,
      caption: "Both fill, value flows back",
      figs: paid
        ? [
            { text: `SundaeSwap paid ${units(c.returned.sundae!.token)} tUSD`, tone: "usd" },
            { text: `Minswap paid ${units(c.returned.minswap!.lovelace)} ADA`, tone: "ada" },
          ]
        : [ada(back.lovelace), usd(back.token)],
      links: [
        { label: "SundaeSwap fill", ...c.tx.sundae },
        { label: "Minswap fill", ...c.tx.minswap },
      ],
      from: v.during,
      to: v.during,
      agent: false,
      gate: "idle",
      venues: "dex",
      flows: [
        { from: "sundae", to: "vault", asset: "usd", amount: c.returned.sundae?.token ?? back.token },
        { from: "minswap", to: "vault", asset: "ada", amount: c.returned.minswap?.lovelace ?? back.lovelace },
      ],
    },
    {
      id: "settle",
      trade: 1,
      caption: "The trade settles in the vault",
      figs: [
        { text: `${signed(res1.lovelace)} ADA`, tone: "gain" },
        { text: `${signed(res1.token)} tUSD`, tone: "gain" },
      ],
      links: [{ label: "Merge", ...c.tx.merge }],
      from: v.during,
      to: v.afterF2,
      agent: false,
      gate: "ok",
      venues: "dex",
      flows: [],
    },
  ];

  if (sell && buy) {
    beats.push(
      {
        id: "book",
        trade: 2,
        caption: "Two orders cross on the book",
        tag: "Posted by the team's market simulator",
        figs: [
          { text: `A buys ADA at ${price(sell)} tUSD`, tone: "plain" },
          { text: `B sells ADA at ${price(buy)} tUSD`, tone: "plain" },
        ],
        links: [
          { label: "Order A", hash: sell.order },
          { label: "Order B", hash: buy.order },
        ],
        from: v.afterF2,
        to: v.afterF2,
        agent: true,
        gate: "idle",
        venues: "book",
        flows: [],
      },
      {
        id: "take",
        trade: 2,
        caption: "One transaction takes both",
        tag: "Posted by the team's market simulator",
        figs: [
          { text: `Sells ${units(sell.ada)} ADA for ${units(sell.usd)} tUSD`, tone: "ada" },
          { text: `Buys ${units(buy.ada)} ADA for ${units(buy.usd)} tUSD`, tone: "usd" },
        ],
        links: [arb],
        from: v.afterF2,
        to: v.afterF2,
        agent: true,
        gate: "check",
        venues: "book",
        flows: [
          { from: "vault", to: "book", asset: "ada", amount: sell.ada },
          { from: "book", to: "vault", asset: "usd", amount: sell.usd },
          { from: "vault", to: "book", asset: "usd", amount: buy.usd },
          { from: "book", to: "vault", asset: "ada", amount: buy.ada },
        ],
      },
    );
  }
  beats.push({
    id: "gain",
    trade: 2,
    caption: `The vault ends with ${signed(res2.lovelace)} ADA`,
    tag: sell && buy ? "Posted by the team's market simulator" : undefined,
    figs: [
      { text: `${signed(res2.lovelace)} ADA`, tone: "gain" },
      { text: res2.token === 0n ? "tUSD unchanged" : `${signed(res2.token)} tUSD`, tone: "plain" },
    ],
    links: [arb],
    from: v.afterF2,
    to: v.afterF1,
    agent: false,
    gate: "ok",
    venues: "book",
    flows: [],
  });
  return beats;
}
