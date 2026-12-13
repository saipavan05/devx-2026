import { useEffect, useState } from "react";
import type { Connected, Data, Live } from "../App";
import { bpsPct, signed, units, shareAmt } from "../ui/format";
import { WalletButton } from "./WalletButton";
import { CYCLE, LATEST } from "../story/record";
import { gains, totalGains, type Cycle } from "../story/cycle";

const SHARE_HEX = "485053"; // "HPS"

/** The vault's shares held by a connected wallet; null until read. */
export function useHeld(wallet: Connected | null, data: Data | null, key?: unknown) {
  const [held, setHeld] = useState<{ lovelace: bigint; token: bigint; shares: bigint } | null>(null);
  const d = data?.deployment;
  useEffect(() => {
    setHeld(null);
    if (!wallet || !d) return;
    const q = (list: { unit: string; quantity: string }[], unit: string) => BigInt(list.find((a) => a.unit === unit)?.quantity ?? "0");
    wallet.wallet.getBalance().then(
      (b) => setHeld({ lovelace: q(b, "lovelace"), token: q(b, d.tokenPolicy + d.tokenName), shares: q(b, d.vaultPolicy + SHARE_HEX) }),
      () => setHeld(null),
    );
  }, [wallet, d, key]);
  return held;
}

/** The depositor's own question: what is mine, and what has the pool earned. */
export function Position({ live, wallet, onConnect }: { live: Live; wallet: Connected | null; onConnect: (c: Connected) => void }) {
  const { data } = live;
  const held = useHeld(wallet, data);
  const v = data?.vault;
  const shares = v?.state.shares ?? 0n;
  const runs = [live.latest.cycle, live.cycle.cycle];
  const earned = totalGains(runs);
  const notRead = live.read.error ? "not read" : "reading";
  const mine = held && v && shares > 0n ? { a: (v.lovelace * held.shares) / shares, u: (v.token * held.shares) / shares } : null;
  const pct = mine && held && held.shares > 0n ? (Number(held.shares) / Number(shares)) * 100 : null;
  const perShare = v && shares > 0n ? `${units((v.lovelace * 1_000_000n) / shares, 4)} ADA and ${units((v.token * 1_000_000n) / shares, 4)} tUSD` : null;
  const gained = earned ? `${signed(earned.lovelace)} ADA and ${signed(earned.token)} tUSD` : live.cycle.error || live.latest.error ? "not read" : "reading";
  const split = earned ? runs.map((c) => runGain(c!)).join("; ") : null;

  return (
    <div className="pos-page">
      <section className="page-hero" aria-labelledby="pos-title">
        <div className="page-hero-copy">
          <span className="eyebrow">Your position</span>
          <h1 id="pos-title">Your share of the vault</h1>
          <p className="lede">Shares are your slice of the vault. When the vault gains, every share is worth more.</p>
        </div>

        <div className="ph-summary">
          {!wallet ? (
            <div className="ph-empty">
              <p>Connect a preprod wallet to see your shares, what they are worth today, and your slice of the vault.</p>
              <WalletButton connected={null} onConnect={onConnect} onDisconnect={() => undefined} wide />
            </div>
          ) : !held ? (
            <p className="ph-empty">Reading your wallet</p>
          ) : (
            <>
              <ShareRing pct={pct} />
              <div className="ph-figs">
                <p className="ph-k">Your shares</p>
                <p className="ph-big tnum">{shareAmt(held.shares)}</p>
                {mine && held.shares > 0n ? (
                  <p className="ph-worth tnum">
                    Worth about {units(mine.a, 0)} ADA + {units(mine.u, 0)} tUSD today
                  </p>
                ) : (
                  <p className="ph-worth">You hold no shares of this vault yet.</p>
                )}
                <p className="ph-wallet tnum">
                  In your wallet: {units(held.lovelace, 2)} ADA, {units(held.token, 2)} tUSD
                </p>
                <div className="pos-actions">
                  <a className="btn btn-primary" href="#deposit">
                    Deposit
                  </a>
                  <a className="btn btn-outline" href="#withdraw">
                    Withdraw
                  </a>
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      <div className="pos-below">
        <section className="pos-explain" aria-labelledby="pos-worth">
          <h2 id="pos-worth">What one share is worth now</h2>
          <p className="pos-value tnum">{perShare ?? (v ? "no shares yet" : notRead)}</p>
          <p>
            Trading gains stay in the vault, so the same shares own more. In its four preprod trades, two on {LATEST.day} and two on {CYCLE.day}, the vault gained <span className="tnum gain">{gained}</span>.
          </p>
        </section>

        <section className="pos-explain" aria-labelledby="pos-out">
          <h2 id="pos-out">How to get your money out</h2>
          <p>
            Withdraw any time no trade is in progress. You hand back shares and get both assets back in the vault's current mix; rounding favours the vault. A pause stops trading and deposits, never withdrawals.
          </p>
        </section>

        <dl className="pos-card pos-facts">
          <div>
            <dt>The vault holds</dt>
            <dd className="tnum">{v ? `${units(v.lovelace, 2)} ADA and ${units(v.token, 2)} tUSD` : notRead}</dd>
          </div>
          <div>
            <dt>One share is worth</dt>
            <dd className="tnum">{!v ? notRead : perShare ?? "no shares yet"}</dd>
          </div>
          <div>
            <dt>Gained by the vault in its preprod trades</dt>
            <dd className="tnum">
              <span className="gain">{gained}</span>
              {split && <small className="pos-split">{split}</small>}
            </dd>
          </div>
          <div>
            <dt>Management fee</dt>
            <dd className="tnum">
              {live.limits ? `${bpsPct(live.limits.s.mgmtFeeBps)} a year, paid to the operator in new shares${live.limits.from === "file" ? " (deployment file)" : ""}` : notRead}
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

/** One run's gain as a line: "13 Dec 2026: +21.66 ADA and +0.50 tUSD". */
export function runGain(c: Cycle): string {
  const t = gains(c).total;
  return `${c.day}: ${signed(t.lovelace)} ADA and ${signed(t.token)} tUSD`;
}

/** Your slice of the vault as an arc, lit like the hero ring. */
export function ShareRing({ pct }: { pct: number | null }) {
  const r = 46;
  const len = 2 * Math.PI * r;
  // A sliver stays visible however small the slice.
  const arc = pct === null ? 0 : Math.max(len * 0.012, (len * Math.min(pct, 100)) / 100);
  return (
    <div className="ph-ring" role="img" aria-label={pct === null ? "No share of the vault yet" : `${pct.toFixed(2)}% of the vault`}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <defs>
          <linearGradient id="ph-arc" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#9ec0ff" />
            <stop offset="1" stopColor="#40d2ff" />
          </linearGradient>
        </defs>
        <circle className="ph-track" cx="60" cy="60" r={r} />
        {pct !== null && <circle className="ph-arc" cx="60" cy="60" r={r} strokeDasharray={`${arc} ${len}`} transform="rotate(-90 60 60)" />}
        <g className="ph-orbit">
          <circle cx="60" cy={60 - r} r="2.6" />
        </g>
      </svg>
      <span className="ph-pct tnum">
        {pct === null ? "0%" : `${pct.toFixed(2)}%`}
        <small>of the vault</small>
      </span>
    </div>
  );
}
