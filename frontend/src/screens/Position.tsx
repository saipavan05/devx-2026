import { useEffect, useState } from "react";
import type { Connected, Data, Live } from "../App";
import { bpsPct, count, signed, units } from "../ui/format";
import { WalletButton } from "./WalletButton";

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
  const c = live.cycle.cycle;
  const earned = c ? { a: c.vault.afterF1.lovelace - c.vault.beforeF2.lovelace, u: c.vault.afterF1.token - c.vault.beforeF2.token } : null;
  const notRead = live.read.error ? "not read" : "reading";
  const mine = held && v && shares > 0n ? { a: (v.lovelace * held.shares) / shares, u: (v.token * held.shares) / shares } : null;

  return (
    <section className="block position" id="share" aria-labelledby="pos-title">
      <div className="block-head">
        <span className="eyebrow">Shares</span>
        <h2 id="pos-title">Your share of the pool</h2>
        <p>Deposits and withdrawals are in kind: both assets, in the vault's current mix, like liquidity shares on a DEX. Rounding favours the vault.</p>
      </div>
      <div className="pos-grid">
        <div className="pos-card pos-mine">
          {!wallet ? (
            <>
              <p className="pos-k">Your position</p>
              <p className="pos-empty">Connect a preprod wallet to see your shares and what they are worth.</p>
              <WalletButton connected={null} onConnect={onConnect} onDisconnect={() => undefined} />
            </>
          ) : !held ? (
            <p className="pos-empty">Reading your wallet</p>
          ) : (
            <>
              <p className="pos-k">Your position</p>
              <p className="pos-big tnum">
                {count(held.shares)} <span className="pos-u">shares</span>
              </p>
              {mine && held.shares > 0n ? (
                <p className="pos-line tnum">
                  Worth {units(mine.a, 2)} ADA and {units(mine.u, 2)} tUSD today, {((Number(held.shares) / Number(shares)) * 100).toFixed(2)}% of the vault
                </p>
              ) : (
                <p className="pos-line">You hold no shares of this vault yet.</p>
              )}
              <p className="pos-line quiet tnum">
                In your wallet: {units(held.lovelace, 2)} ADA, {units(held.token, 2)} tUSD
              </p>
            </>
          )}
          {wallet && (
            <div className="pos-actions">
              <a className="btn btn-primary" href="#deposit">
                Deposit
              </a>
              <a className="btn btn-outline" href="#withdraw">
                Withdraw
              </a>
            </div>
          )}
        </div>

        <dl className="pos-card pos-facts">
          <div>
            <dt>The vault holds</dt>
            <dd className="tnum">{v ? `${units(v.lovelace, 2)} ADA and ${units(v.token, 2)} tUSD` : notRead}</dd>
          </div>
          <div>
            <dt>1,000,000 shares are worth</dt>
            <dd className="tnum">{!v ? notRead : shares > 0n ? `${units((v.lovelace * 1_000_000n) / shares, 4)} ADA and ${units((v.token * 1_000_000n) / shares, 4)} tUSD` : "no shares yet"}</dd>
          </div>
          <div>
            <dt>Gained by the vault in the two preprod trades</dt>
            <dd className="tnum gain">{earned ? `${signed(earned.a)} ADA and ${signed(earned.u)} tUSD` : live.cycle.error ? "not read" : "reading"}</dd>
          </div>
          <div>
            <dt>Management fee</dt>
            <dd className="tnum">
              {live.limits ? `${bpsPct(live.limits.s.mgmtFeeBps)} a year, paid to the operator in new shares${live.limits.from === "file" ? " (deployment file)" : ""}` : notRead}
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
