import type { ReactNode } from "react";
import type { Data } from "../App";
import type { VaultSettings } from "../chain/decode";
import { changeRule } from "../ui/copy";
import { hexToText } from "../lib/format";
import { bpsPct, duration, units, when } from "../ui/format";
import { Hash, Nums, State } from "../ui/parts";
import type { DeploymentExtras } from "../ui/sources";

type Item = { k: string; text: string; node?: ReactNode };
type Group = { title: string; items: Item[] };

const ada = (v: bigint) => `${units(v, 2)} ADA`;
const tusd = (v: bigint) => `${units(v, 2)} tUSD`;

/** The Settings in force, grouped by what they limit. `text` is compared for the proposal diff. */
/** A key hash, marked when it is the agent's own key. */
function SameKey({ value, agent, label }: { value: string; agent: string; label: string }) {
  return (
    <span className="stack">
      <Hash value={value} kind={null} label={label} />
      {value === agent && <span className="same-key">the agent's key on this demo</span>}
    </span>
  );
}

function groups(s: VaultSettings, authKeyHash?: string): Group[] {
  return [
    {
      title: "Who may trade",
      items: [
        { k: "Operator pause", text: s.paused ? "Paused: no trading or deposits" : "Off" },
        { k: "Agent key hash", text: s.agent, node: <Hash value={s.agent} kind={null} label="agent key hash" /> },
        ...(authKeyHash ? [{ k: "Settings authority key hash", text: authKeyHash, node: <SameKey value={authKeyHash} agent={s.agent} label="Settings authority key hash" /> }] : []),
        {
          k: "Approved venue credentials",
          text: s.venues.join(","),
          node: s.venues.length ? (
            <span className="stack">
              {s.venues.map((v) => (
                <Hash key={v} value={v} kind={null} label="venue credential" />
              ))}
            </span>
          ) : (
            "None"
          ),
        },
        {
          k: "Assets that may move",
          text: s.allowedAssets.map((a) => `${a.policy}:${a.names.join("|")}`).join(";"),
          node: s.allowedAssets.length ? (
            <span className="stack">
              {s.allowedAssets.map((a) => (
                <span key={a.policy} className="asset-row">
                  {a.policy ? <Hash value={a.policy} kind="policy" label="policy" /> : <code>ADA</code>}
                  <span className="muted">{a.names.length ? a.names.map(hexToText).join(", ") : "whole policy"}</span>
                </span>
              ))}
            </span>
          ) : (
            "None"
          ),
        },
      ],
    },
    {
      title: "Each trade",
      items: [
        { k: "Minimum arbitrage profit", text: `${ada(s.minProfitLovelace)} or ${tusd(s.minProfitToken)}` },
        { k: "Price band around the pool", text: `±${bpsPct(s.maxPriceDeviationBps)}` },
        { k: "Legs per window", text: `At most ${s.maxLegsPerWindow}` },
        { k: "Batcher fee per leg", text: `At most ${ada(s.maxBatcherFee)}` },
        { k: "Value in legs per window", text: `At most ${ada(s.maxLegLovelace)} and ${tusd(s.maxLegToken)}` },
      ],
    },
    {
      title: "Time and losses",
      items: [
        { k: "Longest window", text: duration(Number(s.maxWindowMs)) },
        { k: "Withdrawal window after a close", text: duration(Number(s.withdrawWindowMs)) },
        { k: "Loss budget", text: `${ada(s.maxLossPerPeriod)} per ${duration(Number(s.periodMs))}` },
      ],
    },
    {
      title: "Deposits and fees",
      items: [
        { k: "Minimum deposit", text: ada(s.minDepositLovelace) },
        { k: "Deposit cap (vault total)", text: ada(s.depositCap) },
        { k: "Management fee", text: `${bpsPct(s.mgmtFeeBps)} a year, paid in shares` },
        { k: "Fee recipient credential", text: s.feeRecipient, node: <SameKey value={s.feeRecipient} agent={s.agent} label="fee recipient" /> },
      ],
    },
  ];
}

export function Guardrails({ data, extras, now }: { data: Data; extras: DeploymentExtras; now: number }) {
  const { settings, settingsError } = data.vault;
  const d = data.deployment;
  return (
    <>
      <section className="section" aria-labelledby="rules-title">
        <div className="section-head">
          <h1 id="rules-title" className="h2">Rules in force</h1>
          <p className="section-sub">
            These limits are read from the Settings UTxO that the vault script checks. {changeRule(d.settings?.applyDelay)} A proposal is public while it waits.
          </p>
        </div>
        {!settings ? (
          <State kind="error" title="The Settings UTxO could not be read">
            {settingsError}
          </State>
        ) : (
          <Rules current={settings.current} pending={settings.pending} now={now} authKeyHash={d.settings?.authKeyHash} />
        )}
      </section>

      <section className="section" aria-labelledby="deploy-title">
        <div className="section-head">
          <h2 id="deploy-title">Deployment</h2>
          <p className="section-sub">
            The script addresses and policies this page reads, taken from the deployment file{extras.deployedAt ? `, written ${when(Date.parse(extras.deployedAt))}` : ""}.
          </p>
        </div>
        <dl className="rules-list">
          <Line k="Vault address">
            <Hash value={d.vaultAddress} kind="address" head={16} label="vault address" />
          </Line>
          <Line k="Vault token policy (thread, shares, ORD)">
            <Hash value={d.vaultPolicy} kind="policy" label="vault policy" />
          </Line>
          {extras.settingsAddress && (
            <Line k="Settings address">
              <Hash value={extras.settingsAddress} kind="address" head={16} label="settings address" />
            </Line>
          )}
          <Line k="Settings token policy">
            <Hash value={d.settingsPolicy} kind="policy" label="settings policy" />
          </Line>
          {extras.orderBookAddress && (
            <Line k="Order book address (arbitrage)">
              <Hash value={extras.orderBookAddress} kind="address" head={16} label="order book address" />
            </Line>
          )}
          <Line k={`${hexToText(d.tokenName)} policy`}>
            <Hash value={d.tokenPolicy} kind="policy" label="tUSD policy" />
          </Line>
        </dl>
        {extras.txs.length > 0 && (
          <>
            <h3 className="h3">Deployment transactions</h3>
            <dl className="rules-list">
              {extras.txs.map((t) => (
                <Line key={t.name} k={t.name}>
                  <Hash value={t.hash} kind="tx" label={`${t.name} transaction`} />
                </Line>
              ))}
            </dl>
          </>
        )}
      </section>
    </>
  );
}

function Rules({
  current,
  pending,
  now,
  authKeyHash,
}: {
  current: VaultSettings;
  pending: { settings: VaultSettings; applyAfter: bigint } | null;
  now: number;
  authKeyHash?: string;
}) {
  const cur = groups(current, authKeyHash);
  const next = pending ? groups(pending.settings, authKeyHash) : null;
  const changed = next ? next.flatMap((g, gi) => g.items.filter((it, ii) => it.text !== cur[gi]!.items[ii]!.text)).length : 0;
  const wait = pending ? Number(pending.applyAfter) - now : 0;
  return (
    <>
      {pending ? (
        <div className="proposal" role="status">
          <p className="proposal-title">
            A proposal is pending: {changed} {changed === 1 ? "rule changes" : "rules change"}.
          </p>
          <p>{wait > 0 ? `It can be applied in ${duration(wait)}, from ${when(pending.applyAfter)}.` : "Its wait has passed; the operator can apply it now."}</p>
        </div>
      ) : (
        <p className="quiet-line">No proposal is pending.</p>
      )}
      <div className="rules">
        {cur.map((g, gi) => (
          <div className="rules-group" key={g.title}>
            <h3 className="h3">{g.title}</h3>
            <dl className="rules-list">
              {g.items.map((it, ii) => {
                const nx = next?.[gi]!.items[ii];
                const diff = nx && nx.text !== it.text;
                return (
                  <Line key={it.k} k={it.k} diff={diff}>
                    <span>{it.node ?? <Nums text={it.text} />}</span>
                    {diff && (
                      <span className="next">
                        <span className="next-k">Proposed</span> {nx.node ?? <Nums text={nx.text} />}
                      </span>
                    )}
                  </Line>
                );
              })}
            </dl>
          </div>
        ))}
      </div>
    </>
  );
}

const Line = ({ k, children, diff }: { k: string; children: ReactNode; diff?: boolean }) => (
  <div className={`line${diff ? " line-diff" : ""}`}>
    <dt>{k}</dt>
    <dd>{children}</dd>
  </div>
);
