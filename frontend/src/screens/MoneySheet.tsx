import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useCalm } from "../ui/calm";
import type { Connected, Live } from "../App";
import { withdrawAmounts } from "../chain/decode";
import { checkDeposit, openVault, parseAda, sendBuilt, withdrawBlocker } from "../chain/tx";
import { transactBlocker } from "../lib/deployment";
import type { ProviderInfo } from "../lib/provider";
import { explorerUrl, middle, shareAmt, shareInput, tokenPer1000Ada, units, vaultStatus } from "../ui/format";
import { TUSD_SOURCE } from "../ui/copy";
import { Icon } from "../ui/parts";
import { WalletButton } from "./WalletButton";
import { useHeld } from "./Position";

type Mode = "deposit" | "withdraw";
type Props = {
  mode: Mode;
  live: Live;
  wallet: Connected | null;
  provider: ProviderInfo | null;
  onDone: () => void;
  onConnect: (c: Connected) => void;
  onClose: () => void;
};

/** An on-chain action, from the click to its confirmation. */
type Phase =
  | { at: "idle" }
  | { at: "building" }
  | { at: "signing" }
  | { at: "submitted"; tx: string }
  | { at: "confirmed"; tx: string }
  | { at: "failed"; error: string; tx?: string };

const CONFIRM_POLL_MS = 8_000;
const CONFIRM_TRIES = 30;

/** Wallet errors arrive in many shapes; keep the first readable line. */
function plain(e: unknown): string {
  const o = e as { info?: string; message?: string } | null;
  const msg = o?.info ?? o?.message ?? String(e);
  if (/declin|reject|cancel/i.test(msg)) return "You declined the signature in your wallet. Nothing was submitted.";
  return msg.split("\n")[0]!.slice(0, 280);
}

export function MoneySheet({ mode, live, wallet, provider, onDone, onConnect, onClose }: Props) {
  const { data, deployment } = live;
  const reduce = useCalm();
  const [da, setDa] = useState("");
  const [burn, setBurn] = useState("");
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const held = useHeld(wallet, data, phase.at === "confirmed");
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = phase.at === "building" || phase.at === "signing";

  // A modal: focus moves in, Tab stays in, Escape closes, the page behind does not scroll.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => input.current?.focus(), 60);
    document.body.style.overflow = "hidden";
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
      if (e.key !== "Tab" || !panel.current) return;
      const f = [...panel.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input, select")];
      if (!f.length) return;
      const [first, last] = [f[0]!, f[f.length - 1]!];
      if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
    };
    document.addEventListener("keydown", key);
    return () => {
      clearTimeout(t);
      document.body.style.overflow = "";
      document.removeEventListener("keydown", key);
      before?.focus?.();
    };
  }, [onClose, busy]);

  useEffect(() => {
    if (!busy) setPhase({ at: "idle" });
    setTimeout(() => input.current?.focus(), 30);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const blocker =
    transactBlocker(deployment) ??
    (!provider ? "No chain provider is set up." : null) ??
    (!data ? (live.read.error ? "The vault could not be read from preprod just now, so the amounts cannot be worked out. Try again from the top bar." : "Reading the vault from preprod.") : null);
  const st = data?.vault.state;
  // Deposits need the live Settings: the script checks the amounts against them.
  const limits = data?.vault.settings?.current;
  const reserves = data ? { a: data.vault.lovelace, u: data.vault.token } : { a: 0n, u: 0n };
  const shares = st?.shares ?? 0n;
  const wrongNet = wallet?.networkId !== null && wallet?.networkId !== undefined && wallet.networkId !== 0;
  const status = st && limits ? vaultStatus({ paused: limits.paused, pending: st.pending, windowEnd: st.window?.windowEnd ?? null, haltedUntil: st.haltedUntil, tradeAfter: st.tradeAfter }, Date.now()) : null;

  const daN = parseAda(da);
  const dep = data && limits ? checkDeposit(daN, reserves, shares, limits.minDepositLovelace, limits.depositCap) : null;
  const burnN = parseAda(burn) ?? 0n;
  const burnWhy = withdrawBlocker(burnN, shares);
  const out = data && burnWhy === null ? withdrawAmounts(shares, reserves, burnN) : null;
  const overHeld = held && mode === "withdraw" && burnN > held.shares ? `Your wallet holds ${shareAmt(held.shares)} shares.` : null;
  const shortTusd = held && mode === "deposit" && dep?.ok && dep.du > held.token ? `This deposit needs ${units(dep.du, 6)} tUSD; your wallet holds ${units(held.token, 6)}.` : null;
  const shortAda = held && mode === "deposit" && dep?.ok && daN! > held.lovelace ? `Your wallet holds ${units(held.lovelace, 2)} ADA.` : null;

  const gate =
    blocker ??
    (mode === "deposit" && !limits ? "The vault's Settings could not be read just now, so the minimum and cap cannot be checked. Try again from the top bar." : null) ??
    (st && st.pending > 0n ? "A trade is in progress, and deposits and withdrawals reopen when it settles." : null) ??
    (mode === "deposit" && limits?.paused ? "The operator has paused deposits, but withdrawals stay open." : null) ??
    (!wallet ? null : wrongNet ? "Switch your wallet to preprod, then reconnect." : null);
  const inputWhy = mode === "deposit" ? (dep && !dep.ok && da.trim() !== "" ? dep.why : shortTusd ?? shortAda) : burn.trim() !== "" && burnWhy ? burnWhy : overHeld;
  const ready = !!wallet && gate === null && (mode === "deposit" ? !!dep?.ok && !shortTusd && !shortAda : burnWhy === null && !overHeld);

  const run = async () => {
    if (!ready || busy || !deployment || !provider || !wallet) return;
    try {
      setPhase({ at: "building" });
      const v = await openVault(deployment, provider, wallet.wallet);
      const built = mode === "deposit" && dep?.ok ? await v.deposit(daN!, dep.du) : await v.withdraw(burnN);
      setPhase({ at: "signing" });
      const tx = await sendBuilt(built);
      setPhase({ at: "submitted", tx });
      for (let i = 0; i < CONFIRM_TRIES; i++) {
        await new Promise((r) => setTimeout(r, CONFIRM_POLL_MS));
        try {
          await provider.provider.fetchTxInfo(tx);
          setPhase({ at: "confirmed", tx });
          onDone();
          return;
        } catch {
          // not on chain yet
        }
      }
      setPhase({ at: "failed", tx, error: "Not seen on chain after four minutes. It may still confirm; check the explorer." });
    } catch (e) {
      setPhase({ at: "failed", error: plain(e) });
    }
  };

  const after = dep?.ok && daN ? { total: shares + dep.shares, a: reserves.a + daN, u: reserves.u + dep.du } : null;
  const worth = after && dep?.ok && after.total > 0n ? { a: (dep.shares * after.a) / after.total, u: (dep.shares * after.u) / after.total, pct: (Number(dep.shares) / Number(after.total)) * 100 } : null;
  const per1000 = tokenPer1000Ada(reserves.u, reserves.a);
  const pick = (part: bigint) => held && held.shares > 0n && setBurn(shareInput((held.shares * part) / 100n));

  const verb = mode === "deposit" ? "Deposit" : "Withdraw";
  const label = phase.at === "building" ? "Building the transaction" : phase.at === "signing" ? "Sign in your wallet" : phase.at === "submitted" ? "Waiting for a block" : verb;
  const cap = limits && data ? limits.depositCap - data.vault.lovelace : null;

  return (
    <motion.div className="sheet-wrap" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.15 } }}>
      <div className="sheet-scrim" onClick={() => !busy && onClose()} aria-hidden="true" />
      <motion.div
        ref={panel}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-title"
        initial={reduce ? false : { x: 40, opacity: 0 }}
        animate={{ x: 0, opacity: 1, transition: { type: "spring", stiffness: 380, damping: 36 } }}
        exit={{ x: 30, opacity: 0, transition: { duration: 0.15 } }}
      >
        <div className="sheet-head">
          <h2 id="sheet-title">{mode === "deposit" ? "Deposit into the vault" : "Withdraw from the vault"}</h2>
          <button type="button" className="icon-btn icon-btn-lg" onClick={onClose} aria-label="Close" disabled={busy}>
            <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>

        <nav className="seg" aria-label="Action">
          {(["deposit", "withdraw"] as const).map((m) => (
            <a key={m} href={`#${m}`} aria-current={mode === m ? "page" : undefined} className={mode === m ? "on" : ""} onClick={(e) => busy && e.preventDefault()}>
              {mode === m && <motion.span layoutId="seg-on" className="seg-on" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
              <span className="seg-text">{m === "deposit" ? "Deposit" : "Withdraw"}</span>
            </a>
          ))}
        </nav>

        {status && (
          <p className={`sheet-state ${(mode === "deposit" ? status.deposits : status.withdrawals) ? "ok" : "no"}`}>
            <span className="cap-dot" aria-hidden="true" />
            {mode === "deposit"
              ? status.deposits
                ? "Deposits are open now."
                : status.tone === "paused"
                  ? "Deposits are paused by the operator."
                  : "Deposits are closed while a trade is in progress."
              : status.withdrawals
                ? "Withdrawals are open now."
                : "Withdrawals are closed while a trade is in progress."}
          </p>
        )}

        {mode === "deposit" && (
          <div className="need">
            <p>
              A deposit takes ADA and tUSD together, in the vault's current mix
              {per1000 !== null ? (
                <>
                  : about <span className="tnum">{units(per1000, 2)}</span> tUSD for every 1,000 ADA.
                </>
              ) : (
                "."
              )}{" "}
              Your wallet needs a little more ADA than you deposit, for the network fee and the ADA that carries your shares, and the tUSD shown under You send.
            </p>
            <p>{TUSD_SOURCE}</p>
          </div>
        )}

        {mode === "deposit" ? (
          <div className="field">
            <label htmlFor="dep-ada">ADA to deposit</label>
            <div className="input-wrap">
              <input ref={input} id="dep-ada" value={da} onChange={(e) => setDa(e.target.value)} inputMode="decimal" placeholder={limits ? units(limits.minDepositLovelace, 0) : "0"} autoComplete="off" spellCheck={false} />
              <span className="input-unit">ADA</span>
            </div>
            <p className="hint">
              {limits ? (
                <>
                  At least <span className="tnum">{units(limits.minDepositLovelace, 0)}</span> ADA
                  {cap !== null && cap > 0n && (
                    <>
                      , at most <span className="tnum">{units(cap - (cap % 1_000_000n), 0)}</span> ADA more before the vault reaches its cap
                    </>
                  )}
                  .
                </>
              ) : (
                "The minimum shows once the vault's Settings are read."
              )}
            </p>
          </div>
        ) : (
          <div className="field">
            <label htmlFor="wd-shares">Shares to return</label>
            <div className="input-wrap">
              <input ref={input} id="wd-shares" value={burn} onChange={(e) => setBurn(e.target.value)} inputMode="decimal" placeholder="0" autoComplete="off" spellCheck={false} />
              <span className="input-unit">shares</span>
            </div>
            <div className="parts" role="group" aria-label="Part of your shares">
              {([25n, 50n, 100n] as const).map((p) => (
                <button key={p.toString()} type="button" className="part" onClick={() => pick(p)} disabled={!held || held.shares === 0n}>
                  {p === 100n ? "All" : `${p}%`}
                </button>
              ))}
            </div>
            <p className="hint">
              {!wallet ? "Connect your wallet to pick a part of your shares." : held && held.shares === 0n ? "Your wallet holds no shares of this vault." : "You get both assets back in proportion to your shares."}
            </p>
          </div>
        )}

        {inputWhy && (
          <p className="field-error" role="alert">
            {inputWhy}
          </p>
        )}

        <div className="flow" aria-live="polite">
          <div className="flow-side">
            <p className="flow-k">You send</p>
            {mode === "deposit" ? (
              dep?.ok ? (
                <p className="flow-v tnum">
                  {units(daN!, 2)} <span>ADA</span>
                  <br />
                  {units(dep.du, 2)} <span>tUSD</span>
                </p>
              ) : (
                <p className="flow-v quiet">Enter an amount</p>
              )
            ) : burnWhy === null ? (
              <p className="flow-v tnum">
                {shareAmt(burnN)} <span>shares</span>
              </p>
            ) : (
              <p className="flow-v quiet">Enter shares</p>
            )}
          </div>
          <svg className="flow-arrow" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            <path d="M5 12h14M13 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div className="flow-side">
            <p className="flow-k">{mode === "deposit" ? "You receive" : "You receive about"}</p>
            {mode === "deposit" ? (
              dep?.ok ? (
                worth ? (
                  <>
                    <p className="flow-v tnum">
                      {shareAmt(dep.shares)} <span>shares</span>
                    </p>
                    <p className="flow-sub tnum">
                      worth {units(worth.a, 2)} ADA + {units(worth.u, 2)} tUSD today, {worth.pct.toFixed(1)}% of the vault
                    </p>
                  </>
                ) : (
                  <p className="flow-v tnum">
                    {shareAmt(dep.shares)} <span>shares</span>
                  </p>
                )
              ) : (
                <p className="flow-v tnum">
                  <span className="quiet">—</span>
                </p>
              )
            ) : (
              <p className="flow-v tnum">
                {out ? (
                  <>
                    {units(out.a, 2)} <span>ADA</span>
                    <br />
                    {units(out.u, 2)} <span>tUSD</span>
                  </>
                ) : (
                  <span className="quiet">—</span>
                )}
              </p>
            )}
          </div>
        </div>

        {wallet && (
          <p className="sheet-wallet tnum">
            {wallet.name}: {held ? `${units(held.lovelace, 2)} ADA, ${units(held.token, 2)} tUSD, ${shareAmt(held.shares)} shares` : "reading balance"}
          </p>
        )}

        {!wallet ? (
          <WalletButton connected={null} onConnect={onConnect} onDisconnect={() => undefined} wide />
        ) : (
          <motion.button type="button" className="btn btn-primary btn-lg btn-block" disabled={!ready || busy} onClick={run} aria-describedby={gate ? "sheet-gate" : undefined} whileTap={ready && !busy ? { scale: 0.98 } : undefined}>
            {busy && <span className="spinner spinner-sm" aria-hidden="true" />}
            {label}
          </motion.button>
        )}
        {gate && (
          <p id="sheet-gate" className="gate">
            {gate}
          </p>
        )}

        <AnimatePresence initial={false}>
          {phase.at !== "idle" && (
            <motion.div key="tx" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              <TxStatus phase={phase} />
            </motion.div>
          )}
        </AnimatePresence>

        <ul className="sheet-notes">
          <li>Your wallet signs; this page never sees your keys.</li>
          <li>
            You can withdraw any time no trade is in progress.
            {limits && (
              <>
                {" "}
                A trade's orders expire within {Number(limits.maxWindowMs) / 60_000} minutes; after each trade you get {Number(limits.withdrawWindowMs) / 60_000} minutes in which
                the agent may not start another, so you can always leave first.
              </>
            )}
          </li>
          <li>A pause by the operator stops deposits, never withdrawals.</li>
          <li>If you are the last depositor and withdraw everything, 2 ADA stays behind to keep the vault open.</li>
        </ul>
      </motion.div>
    </motion.div>
  );
}

function TxStatus({ phase }: { phase: Phase }) {
  const order = ["building", "signing", "submitted", "confirmed"];
  const i = order.indexOf(phase.at);
  const tx = "tx" in phase ? phase.tx : undefined;
  return (
    <div className={`tx-status tx-${phase.at}`} role={phase.at === "failed" ? "alert" : "status"}>
      {phase.at !== "failed" && (
        <ol className="steps" aria-label="Progress">
          {["Build", "Sign", "Submit", "Confirm"].map((s, k) => (
            <li key={s} className={k < i || phase.at === "confirmed" ? "done" : k === i ? "now" : ""}>
              {s}
            </li>
          ))}
        </ol>
      )}
      {phase.at === "confirmed" && <p className="tx-title">Confirmed on preprod.</p>}
      {phase.at === "failed" && (
        <>
          <p className="tx-title">{tx ? "Not confirmed yet" : "Not submitted"}</p>
          <p className="tx-error">{phase.error}</p>
        </>
      )}
      {tx && (
        <a className="tx-link tnum" href={explorerUrl("tx", tx)} target="_blank" rel="noreferrer">
          {middle(tx, 12, 8)} <Icon name="external" />
        </a>
      )}
    </div>
  );
}
