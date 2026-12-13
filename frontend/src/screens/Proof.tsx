// One level down: the rules, the live instruments,
// the agent's log of the final run, the red-team report and every
// transaction. A dark band at the top, as on the home page; light below.
import type { Live } from "../App";
import { bpsPct, duration, explorerUrl, units } from "../ui/format";
import type { Limits } from "../story/bits";
import { Icon, State } from "../ui/parts";
import type { DeploymentExtras } from "../ui/sources";
import { CYCLE, TRADES_DAY } from "../story/record";
import { Activity } from "./Activity";
import { Guardrails } from "./Guardrails";
import { Overview } from "./Overview";
import { RedTeam } from "./RedTeam";

export const PROOF = [
  { id: "rules", label: "Rules" },
  { id: "live", label: "Live instruments" },
  { id: "log", label: "Agent log" },
  { id: "red-team", label: "Red-team report" },
  { id: "txs", label: "Every transaction" },
] as const;
export type ProofId = (typeof PROOF)[number]["id"];

export function Proof({ tab, live }: { tab: ProofId; live: Live }) {
  const { data, extras, pools, now } = live;
  const needsData = tab === "rules" || tab === "live";
  return (
    <div className="proof">
      <div className="proof-head page-hero page-hero-tabs">
        <a className="back-link" href="#">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10 3.5 5.5 8l4.5 4.5" />
          </svg>
          Back to the vault
        </a>
        <span className="eyebrow">Proof</span>
        <h1>Check every claim yourself</h1>
        <p className="lede">Every claim on the vault page, traced to the on-chain rules, the transactions and the agent's logs, with each hash opening on Cardanoscan.</p>
        <nav className="proof-tabs" aria-label="Proof sections">
          {PROOF.map((t) => (
            <a key={t.id} href={`#proof/${t.id}`} aria-current={t.id === tab ? "page" : undefined}>
              {t.label}
            </a>
          ))}
        </nav>
      </div>

      <div className="proof-body">
        {needsData && !data && (live.read.error ? (
          <State kind="error" title="The vault could not be read from preprod just now">
            <p>
              {live.read.error.replace(/^./, (c) => c.toUpperCase())}.{" "}
              <button type="button" className="link-btn" onClick={live.retry}>
                Try again
              </button>
            </p>
          </State>
        ) : (
          <State kind="loading" title="Reading the vault from preprod" />
        ))}
        {tab === "rules" && !data && live.limits?.from === "file" && <FileLimits s={live.limits.s} authKeyHash={live.deployment?.settings?.authKeyHash} />}
        {tab === "rules" && data && <Guardrails data={data} extras={extras} now={now} />}
        {tab === "live" && data && <Overview data={data} extras={extras} pools={pools} now={now} />}
        {tab === "log" && <Activity extras={extras} />}
        {tab === "red-team" && <RedTeam />}
        {tab === "txs" && <Transactions extras={extras} />}
      </div>
    </div>
  );
}

/** The deployment file's limits, shown on the rules page while the live read fails. */
function FileLimits({ s, authKeyHash }: { s: Limits; authKeyHash?: string }) {
  const rows: [string, string][] = [
    ["Agent key hash", s.agent],
    ...(authKeyHash ? [["Settings authority key hash", authKeyHash === s.agent ? `${authKeyHash} (the agent's key on this demo)` : authKeyHash] as [string, string]] : []),
    ["Most out in orders", `${units(s.maxLegLovelace, 0)} ADA and ${units(s.maxLegToken, 0)} tUSD, in at most ${s.maxLegsPerWindow} orders`],
    ["Batcher fee cap per order", `${units(s.maxBatcherFee, 2)} ADA`],
    ["Price band", `±${bpsPct(s.maxPriceDeviationBps)} of the venue's pool`],
    ["Trade length", duration(Number(s.maxWindowMs))],
    ["Exit window after a trade", duration(Number(s.withdrawWindowMs))],
    ["Loss limit", `${units(s.maxLossPerPeriod, 0)} ADA per ${duration(Number(s.periodMs))}`],
    ["Arbitrage minimum gain", `${units(s.minProfitLovelace, 0)} ADA or ${units(s.minProfitToken, 1)} tUSD`],
    ["Deposits", `at least ${units(s.minDepositLovelace, 0)} ADA; vault cap ${units(s.depositCap, 0)} ADA`],
    ["Management fee", `${bpsPct(s.mgmtFeeBps)} a year`],
    ["Paused", s.paused ? "yes" : "no"],
  ];
  return (
    <section className="section" aria-labelledby="fl-title">
      <div className="section-head">
        <h2 id="fl-title" className="h2">
          Limits as the deployment file records them
        </h2>
        <p className="section-sub">
          These come from <code>deployments/preprod.json</code>, not from the chain. The vault script enforces the values in the live Settings UTxO, which this page shows once it can read them.
        </p>
      </div>
      <dl className="pos-card pos-facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="tnum">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const DEPLOY_NOTE: Record<string, string> = {
  launch: "Settings instance launched",
  init: "Vault state created (thread token minted)",
  register: "Vault stake credential registered",
  "ref-vault": "Vault script published for reference",
  "ref-order-book": "Order-book script published for reference",
  "ref-minswap-order": "Minswap order script published for reference",
  propose: "Limits proposed to Settings",
  apply: "Limits applied (this deployment's wait is zero)",
  deposit: "First deposit",
};

function Transactions({ extras }: { extras: DeploymentExtras }) {
  const cycle = [
    { name: "Open", note: "The agent opens a trade: one order at each DEX", hash: CYCLE.open },
    { name: "SundaeSwap fill", note: "SundaeSwap's batcher fills its order and pays the vault", hash: CYCLE.returns.sundae },
    { name: "Minswap fill", note: "Minswap's batcher fills its order and pays the vault", hash: CYCLE.returns.minswap },
    { name: "Merge", note: "Returns merged, trade settled, result counted", hash: CYCLE.merge },
    { name: "Arbitrage", note: "Two crossing order-book orders, posted by the team's market simulator, taken in one transaction", hash: CYCLE.arbitrage },
  ];
  return (
    <section className="section" aria-labelledby="tx-title">
      <div className="section-head">
        <h2 id="tx-title" className="h2">
          Every transaction
        </h2>
        <p className="section-sub">
          The deployment, from <code>deployments/preprod.json</code>, and then the trades the vault page replays, each opening on Cardanoscan.
        </p>
      </div>
      <h3 className="tx-group">Deployment{extras.deployedAt ? `, ${new Date(extras.deployedAt).toUTCString().replace(" GMT", " UTC")}` : ""}</h3>
      {extras.txs.length === 0 ? (
        <p className="section-sub">The deployment file lists no transactions.</p>
      ) : (
        <TxTable rows={extras.txs.map((t) => ({ name: t.name, note: DEPLOY_NOTE[t.name] ?? "", hash: t.hash }))} />
      )}
      <h3 className="tx-group">Trades, {TRADES_DAY}</h3>
      <TxTable rows={cycle} />
    </section>
  );
}

function TxTable({ rows }: { rows: { name: string; note: string; hash: string }[] }) {
  return (
    <ul className="txlist">
      {rows.map((r) => (
        <li key={r.hash + r.name}>
          <span className="txlist-name">{r.name}</span>
          <span className="txlist-note">{r.note}</span>
          <a className="txlist-hash" href={explorerUrl("tx", r.hash)} target="_blank" rel="noreferrer">
            <code>
              {r.hash.slice(0, 12)}…{r.hash.slice(-6)}
            </code>
            <Icon name="external" />
          </a>
        </li>
      ))}
    </ul>
  );
}
