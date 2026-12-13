import type { Data } from "../App";
import type { VaultSettings } from "../chain/decode";
import type { VaultView } from "../chain/read";
import { changeRule } from "../ui/copy";
import { bpsPct, changePct, duration, fraction, price, units, vaultStatus, when, shareAmt } from "../ui/format";
import { Amount, Hash, Lamp, State } from "../ui/parts";
import { Gauge, Ticker } from "../ui/live";
import { PriceMap } from "./PriceMap";
import type { Pools, VenueRead } from "../ui/pools";
import type { DeploymentExtras } from "../ui/sources";

type Props = { data: Data; extras: DeploymentExtras; pools: Pools | null; now: number };

export function Overview({ data, extras, pools, now }: Props) {
  const { vault } = data;
  const { state } = vault;
  const s = vault.settings?.current ?? null;
  const status = vaultStatus(
    { paused: s ? s.paused : null, pending: state.pending, windowEnd: state.window?.windowEnd ?? null, haltedUntil: state.haltedUntil, tradeAfter: state.tradeAfter },
    now,
  );
  const fd = extras.firstDeposit;
  const shares = state.shares;

  return (
    <>
      <section className="hero-c0" aria-labelledby="ov-title">
        <div className="hero-field" aria-hidden="true" />
        <div className="hero-value">
          <h2 id="ov-title" className="label">The vault holds</h2>
          <p className="hero-ada fig">
            <Ticker v={vault.lovelace} />
            <span className="unit"> ADA</span>
          </p>
          <p className="hero-token fig">
            <Ticker v={vault.token} />
            <span className="unit"> tUSD</span>
          </p>
          <dl className="hero-facts">
            <div>
              <dt>Shares outstanding</dt>
              <dd className="num">{shareAmt(shares)}</dd>
            </div>
            <div>
              <dt>Value of one share</dt>
              <dd className="num">
                {shares > 0n ? (
                  <>
                    {units((vault.lovelace * 1_000_000n) / shares, 4)} <span className="unit">ADA</span> + {units((vault.token * 1_000_000n) / shares, 4)} <span className="unit">tUSD</span>
                  </>
                ) : (
                  "no shares yet"
                )}
              </dd>
            </div>
          </dl>
        </div>

        <div className={`hero-status beam tone-${status.tone}`}>
          <p className="status-title">
            <Lamp tone={status.tone} /> {status.title}
          </p>
          {status.until !== null && (
            <p className="status-count num" aria-live="off">
              {duration(status.until - now)}
              <span className="status-count-at">until {when(status.until)}</span>
            </p>
          )}
          <p className="status-detail">{status.detail}</p>
          <ul className="access">
            <li className={status.deposits ? "on" : "off"}>{status.deposits ? "Deposits open" : "Deposits closed"}</li>
            <li className={status.withdrawals ? "on" : "off"}>{status.withdrawals ? "Withdrawals open" : "Withdrawals closed"}</li>
          </ul>
          <div className="status-ref">
            <span className="label">State UTxO</span>
            <Hash value={vault.stateUtxo} kind="tx" label="state UTxO transaction" />
          </div>
        </div>
      </section>

      {s && <PriceMap pools={pools} settings={s} extras={extras} />}

      {s ? (
        <Console vault={vault} s={s} now={now} applyDelay={data.deployment.settings?.applyDelay} />
      ) : (
        <State kind="error" title="The Settings UTxO could not be read">
          {vault.settingsError}. The guardrail limits show once it can be read; the vault script enforces them either way.
        </State>
      )}

      <Venues pools={pools} extras={extras} />

      <section className="section" aria-labelledby="legs-title">
        <div className="section-head">
          <h2 id="legs-title">Legs out at the venues</h2>
          <p className="section-sub">
            Orders carrying the vault's ORD marker at the approved venue addresses. {vault.returned > 0 && `${vault.returned} returned, waiting for a merge.`}
          </p>
        </div>
        {vault.books.length === 0 ? (
          <State kind="empty" title="No legs out">
            When the agent opens a window, its two legs appear here until they fill or are cancelled and merged back.
          </State>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Leg UTxO</th>
                  <th scope="col">Venue</th>
                  <th scope="col" className="r">ADA</th>
                  <th scope="col" className="r">tUSD</th>
                </tr>
              </thead>
              <tbody>
                {vault.books.map((b) => (
                  <tr key={b.txRef}>
                    <td>
                      <Hash value={b.txRef} kind="tx" label="leg" />
                    </td>
                    <td>{venueName(b.address, extras)}</td>
                    <td className="r num">{units(b.lovelace, 2)}</td>
                    <td className="r num">{units(b.token, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

const Delta = ({ v, unit }: { v: string | null; unit: string }) =>
  v === null ? null : (
    <span className={`delta ${v.startsWith("-") ? "down" : "up"}`}>
      {v} <span className="unit">{unit}</span>
    </span>
  );

const venueName = (address: string, x: DeploymentExtras) =>
  address === x.minswap?.orderAddress ? "Minswap V2" : address === x.sundae?.orderAddress ? "SundaeSwap v4" : <Hash value={address} kind="address" />;

// --- Guardrail console --------------------------------------------------------------

function Console({ vault, s, now, applyDelay }: { vault: VaultView; s: VaultSettings; now: number; applyDelay: number | undefined }) {
  const st = vault.state;
  const nowB = BigInt(now);
  const periodLive = st.periodEnd > nowB;
  const lossUsed = periodLive ? st.periodLoss : 0n;
  const lossFrac = fraction(lossUsed, s.maxLossPerPeriod);
  const halted = st.haltedUntil > nowB;
  const legsA = vault.books.reduce((t, b) => t + b.lovelace, 0n);
  const legsU = vault.books.reduce((t, b) => t + b.token, 0n);
  const w = st.window;
  const exitLeft = Number(st.tradeAfter) - now;
  const exitLen = Number(s.withdrawWindowMs);
  const winLeft = w ? Number(w.windowEnd) - now : 0;
  const winLen = Number(s.maxWindowMs);

  return (
    <section className="console" aria-labelledby="console-title">
      <div className="console-head">
        <h2 id="console-title">Guardrails, live</h2>
        <p>Limits held in the Settings UTxO and checked by the vault script on every transaction. {changeRule(applyDelay)}</p>
      </div>

      <div className="console-grid">
        <Cell title="Loss budget this period" where="Checked when a trade settles">
          <div className="dial">
            <Gauge rings={[{ value: lossFrac, tone: lossFrac >= 1 ? "bad" : "live", label: "Loss budget used" }]}>
              <span className={`dial-v fig ${lossFrac >= 1 ? "bad" : "live"}`}>
                <Ticker v={lossUsed} />
              </span>
              <span className="dial-u">ADA lost</span>
            </Gauge>
            <div className="dial-text">
              <p className="dial-limit">
                <span className="fig limit">{units(s.maxLossPerPeriod, 2)}</span> <span className="unit">ADA per {duration(Number(s.periodMs))}</span>
              </p>
              <p className="cell-note">
                {periodLive
                  ? `${units(s.maxLossPerPeriod - lossUsed > 0n ? s.maxLossPerPeriod - lossUsed : 0n, 2)} ADA left; the period resets in ${duration(Number(st.periodEnd) - now)}.`
                  : "No loss booked in the current period."}{" "}
                Going over halts trading to the period's end.
              </p>
            </div>
          </div>
        </Cell>

        <Cell title="Exposure in legs" where="Checked in Open">
          <div className="dial">
            <Gauge
              rings={[
                { value: fraction(legsA, s.maxLegLovelace), label: "ADA in legs against the cap" },
                { value: fraction(legsU, s.maxLegToken), label: "tUSD in legs against the cap" },
              ]}
            >
              <span className="dial-v dial-v-sm fig live">
                <Ticker v={legsA} />
              </span>
              <span className="dial-u">ADA out</span>
            </Gauge>
            <div className="dial-text">
              <dl className="dial-pairs">
                <div>
                  <dt>
                    <span className="ring-key ring-key-outer" /> ADA
                  </dt>
                  <dd>
                    <span className="fig live">{units(legsA, 2)}</span> <span className="of">of</span> <span className="fig limit">{units(s.maxLegLovelace, 2)}</span>
                  </dd>
                </div>
                <div>
                  <dt>
                    <span className="ring-key ring-key-inner" /> tUSD
                  </dt>
                  <dd>
                    <span className="fig live">{units(legsU, 2)}</span> <span className="of">of</span> <span className="fig limit">{units(s.maxLegToken, 2)}</span>
                  </dd>
                </div>
              </dl>
              <p className="cell-note">
                At most {s.maxLegsPerWindow.toString()} legs per window, each paying at most {units(s.maxBatcherFee, 2)} ADA in batcher fee.
              </p>
            </div>
          </div>
        </Cell>

        <Cell title="Withdrawal window" where="Set when a trade settles">
          <div className="dial">
            <Gauge rings={[{ value: exitLeft > 0 && exitLen > 0 ? exitLeft / exitLen : 0, label: "Withdrawal window remaining" }]}>
              <span className={`dial-v ${exitLeft > 0 ? "fig live" : "quiet"}`}>{exitLeft > 0 ? duration(exitLeft) : "Ended"}</span>
              <span className="dial-u">{exitLeft > 0 ? "left" : `of ${duration(exitLen)}`}</span>
            </Gauge>
            <div className="dial-text">
              <p className="cell-note">
                After every close, {duration(exitLen)} in which no new window may open, so depositors can leave first.{" "}
                {exitLeft > 0 ? `The next window is allowed from ${when(st.tradeAfter)}.` : "The agent may open the next window."}
              </p>
            </div>
          </div>
        </Cell>

        <Cell title="Price band" where="Checked in Open, against each venue's pool">
          <p className="cell-value fig">
            <span className="limit">±{bpsPct(s.maxPriceDeviationBps)}</span>
          </p>
          <BandGauge bps={Number(s.maxPriceDeviationBps)} />
          <p className="cell-note">A leg's limit must sit within this band of what its venue's pool pays for that size, and a limit further from the market on either side is refused.</p>
        </Cell>

        <Cell title="Trading window" where="Every leg expires by the window end">
          {w ? (
            <div className="dial">
              <Gauge rings={[{ value: winLeft > 0 && winLen > 0 ? winLeft / winLen : 0, label: "Trading window remaining" }]}>
                <span className="dial-v fig live">{winLeft > 0 ? duration(winLeft) : "Ended"}</span>
                <span className="dial-u">
                  {st.pending.toString()} leg{st.pending === 1n ? "" : "s"} out
                </span>
              </Gauge>
              <div className="dial-text">
                <p className="cell-note">
                  {winLeft > 0 ? `Ends ${when(w.windowEnd)}.` : "Ended. Anyone may cancel the legs and merge them back."} {vault.returned > 0 && `${vault.returned} returned, waiting for a merge.`}
                </p>
                <p className="cell-note">
                  Opened with {units(w.startLovelace, 2)} ADA and {units(w.startToken, 2)} tUSD at {price(w.priceNum, w.priceDen)} tUSD per ADA.
                </p>
              </div>
            </div>
          ) : (
            <>
              <p className="cell-value">
                <span className="quiet">Closed</span>
              </p>
              <p className="cell-note">No legs are out, and a window lasts at most {duration(winLen)} from its Open.</p>
            </>
          )}
        </Cell>

        <Cell title="Halt and pause" where="Checked in Open and Arbitrage">
          <ul className="lamps">
            <li>
              <Lamp tone={halted ? "halt" : "ok"} live={halted} />
              <span>Loss halt</span>
              <span className={`lamp-val ${halted ? "bad" : ""}`}>{halted ? `${duration(Number(st.haltedUntil) - now)} left` : "Clear"}</span>
            </li>
            <li>
              <Lamp tone={s.paused ? "paused" : "ok"} />
              <span>Operator pause</span>
              <span className={`lamp-val ${s.paused ? "warn" : ""}`}>{s.paused ? "Paused" : "Off"}</span>
            </li>
          </ul>
          <p className="cell-note">{halted ? `Trading resumes ${when(st.haltedUntil)}.` : "A pause stops trading and deposits; withdrawals stay open."}</p>
        </Cell>
      </div>

      <div className="console-foot">
        <span className="console-foot-k">Arbitrage on the order book</span>
        <span>
          One transaction that must leave the vault with no less ADA and no less tUSD, and at least <span className="num limit">{units(s.minProfitLovelace, 2)} ADA</span> or{" "}
          <span className="num limit">{units(s.minProfitToken, 2)} tUSD</span> more. The agent's own wallet pays the fee.
        </span>
      </div>
    </section>
  );
}

const Cell = ({ title, where, children }: { title: string; where: string; children: React.ReactNode }) => (
  <div className="cell">
    <div className="cell-head">
      <h3>{title}</h3>
      <span className="cell-where">{where}</span>
    </div>
    {children}
  </div>
);

/** The allowed band around the pool's output, on a scale twice its width. */
function BandGauge({ bps }: { bps: number }) {
  const W = 300;
  const mid = W / 2;
  const half = W / 4; // the band takes the middle half of the scale
  const ticks = Array.from({ length: 21 }, (_, i) => i);
  const pct = (bps / 100).toFixed(2);
  return (
    <svg className="band" viewBox={`0 0 ${W} 54`} role="img" aria-label={`Allowed band: ${pct}% either side of the pool's output`}>
      <rect x={mid - half} y="10" width={half * 2} height="16" className="band-zone" />
      <rect x="0" y="10" width={mid - half} height="16" className="band-out" />
      <rect x={mid + half} y="10" width={mid - half} height="16" className="band-out" />
      {ticks.map((i) => (
        <line key={i} x1={(i * W) / 20} x2={(i * W) / 20} y1={i % 5 === 0 ? 28 : 28} y2={i % 5 === 0 ? 36 : 32} className="band-tick" />
      ))}
      <line x1={mid - half} x2={mid - half} y1="4" y2="30" className="band-edge" />
      <line x1={mid + half} x2={mid + half} y1="4" y2="30" className="band-edge" />
      <line x1={mid} x2={mid} y1="8" y2="28" className="band-mid" />
      <text x={mid - half} y="50" textAnchor="middle" className="band-label">−{pct}%</text>
      <text x={mid} y="50" textAnchor="middle" className="band-label band-label-mid">pool output</text>
      <text x={mid + half} y="50" textAnchor="middle" className="band-label">+{pct}%</text>
    </svg>
  );
}

// --- Venues -------------------------------------------------------------------------

export function Venues({ pools, extras }: { pools: Pools | null; extras: DeploymentExtras }) {
  const m = pools?.minswap;
  const s = pools?.sundae;
  const gap = m?.ok && s?.ok ? changePct(s.value.price.num, s.value.price.den, m.value.price.num, m.value.price.den) : null;
  return (
    <section className="section" aria-labelledby="venues-title">
      <div className="section-head">
        <h2 id="venues-title">Venues</h2>
        <p className="section-sub">
          The approved batcher DEXes for paired legs, with their live pools. Prices are tUSD per ADA.
          {gap && ` SundaeSwap pays ${gap.replace("+", "")} ${gap.startsWith("-") ? "less" : "more"} tUSD per ADA than Minswap's spot price. The agent is not running now, so nothing trades this gap.`}
        </p>
      </div>
      <div className="venues">
        <Venue
          name="Minswap V2"
          curve="Constant product"
          read={m ?? null}
          configured={!!extras.minswap}
          orderAddress={extras.minswap?.orderAddress}
          fee={m?.ok && m.value.pool.kind === "constantProduct" ? bpsPct(m.value.pool.feeAdaIn) : null}
          priceNote="Spot: tUSD reserve over ADA reserve"
        />
        <Venue
          name="SundaeSwap v4"
          curve="Constant sum"
          read={s ?? null}
          configured={!!extras.sundae}
          orderAddress={extras.sundae?.orderAddress}
          fee={extras.sundae ? bpsPct(extras.sundae.feeBps) : null}
          priceNote="Fixed curve price from the venue's Settings entry"
        />
      </div>
    </section>
  );
}

function Venue(p: { name: string; curve: string; read: VenueRead; configured: boolean; orderAddress?: string; fee: string | null; priceNote: string }) {
  const r = p.read;
  return (
    <article className="venue">
      <header className="venue-head">
        <h3>{p.name}</h3>
        <span className="tag">{p.curve}</span>
      </header>
      {!p.configured ? (
        <State kind="empty" title="Not in the deployment file">
          The deployment file names no pool for this venue, so its price is not shown.
        </State>
      ) : r === null ? (
        <State kind="loading" title="Reading the pool" />
      ) : !r.ok ? (
        <State kind="error" title="Pool not readable">
          {r.error}
        </State>
      ) : (
        <>
          <p className="venue-price fig">
            {price(r.value.price.num, r.value.price.den)}
            <span className="unit"> tUSD per ADA</span>
          </p>
          <p className="venue-note">{p.priceNote}</p>
          <dl className="kv">
            <div>
              <dt>Pool reserves</dt>
              <dd className="num">
                <Amount v={r.value.pool.lovelace} unit="ADA" /> <span className="plus">and</span> <Amount v={r.value.pool.token} unit="tUSD" />
              </dd>
            </div>
            {p.fee && (
              <div>
                <dt>Swap fee</dt>
                <dd className="num">{p.fee}</dd>
              </div>
            )}
            <div>
              <dt>Pool UTxO</dt>
              <dd>
                <Hash value={r.value.ref} kind="tx" label="pool UTxO" />
              </dd>
            </div>
            {p.orderAddress && (
              <div>
                <dt>Order address</dt>
                <dd>
                  <Hash value={p.orderAddress} kind="address" label="order address" head={14} />
                </dd>
              </div>
            )}
          </dl>
        </>
      )}
    </article>
  );
}
