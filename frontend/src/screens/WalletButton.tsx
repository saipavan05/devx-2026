import { useEffect, useRef, useState } from "react";
import type { Connected } from "../App";
import { connect, installedWallets } from "../wallet";
import { explorerUrl, middle } from "../ui/format";
import { Icon, Lamp } from "../ui/parts";

/** A touch-first device, where wallets live in apps, not browser extensions. */
const onPhone = () => typeof window !== "undefined" && (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || window.matchMedia?.("(pointer: coarse)").matches);

type Props = { connected: Connected | null; onConnect: (c: Connected) => void; onDisconnect: () => void; wide?: boolean };

/** CIP-30 wallet: pick one of the installed wallets, then show the address and its network. */
export function WalletButton({ connected, onConnect, onDisconnect, wide }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const wallets = installedWallets();

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const pick = async (id: string, name: string) => {
    setBusy(id);
    setErr(null);
    try {
      const c = await connect(id);
      const networkId = await c.wallet.getNetworkId().catch(() => null);
      onConnect({ wallet: c.wallet, address: c.address, name, networkId });
      setOpen(false);
    } catch (e) {
      const m = (e as { info?: string; message?: string })?.info ?? (e as Error)?.message ?? String(e);
      setErr(/declin|reject|refus/i.test(m) ? "The wallet declined the connection." : m.split("\n")[0]!);
    } finally {
      setBusy(null);
    }
  };

  if (connected) {
    const wrong = connected.networkId !== null && connected.networkId !== 0;
    return (
      <div className="pop" ref={box}>
        <button type="button" className={`chip chip-btn wallet-chip${wrong ? " chain-bad" : ""}`} aria-label={`Wallet ${connected.name}`} aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)}>
          <Lamp tone={wrong ? "bad" : "ok"} />
          <span className="num">{middle(connected.address, 12, 6)}</span>
          <Icon name="chevron" />
        </button>
        {open && (
          <div className="pop-panel" role="group" aria-label="Wallet">
            <p className="pop-title">{connected.name}</p>
            <p className="pop-line">{wrong ? "On mainnet. Switch the wallet to preprod." : "On a test network (network id 0)."}</p>
            <code className="pop-addr">{connected.address}</code>
            <div className="pop-actions">
              <button type="button" className="btn btn-quiet" onClick={() => navigator.clipboard?.writeText(connected.address)}>
                <Icon name="copy" /> Copy address
              </button>
              <a className="btn btn-quiet" href={explorerUrl("address", connected.address)} target="_blank" rel="noreferrer">
                <Icon name="external" /> Cardanoscan
              </a>
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => {
                  onDisconnect();
                  setOpen(false);
                }}
              >
                Disconnect
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`pop${wide ? " pop-wide" : ""}`} ref={box}>
      <button type="button" className={`btn ${wide ? "btn-primary btn-block" : "btn-outline wallet-btn"}`} aria-label="Connect wallet" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)}>
        <Icon name="wallet" />
        <span className={wide ? "" : "wallet-label"}>
          Connect<span className={wide ? "" : "hide-sm"}> wallet</span>
        </span>
      </button>
      {open && (
        <div className="pop-panel" role="group" aria-label="Choose a wallet">
          {wallets.length === 0 ? (
            <>
              <p className="pop-title">No Cardano wallet found</p>
              <p className="pop-line">
                {onPhone()
                  ? "Phone browsers have no wallet extensions. Open this page in your wallet app's own browser (Eternl, Vespr or Lace), switched to Preprod."
                  : "Install a Cardano browser wallet such as Eternl or Lace, switch it to Preprod, and reload this page."}
              </p>
            </>
          ) : (
            <>
              <p className="pop-title">Choose a wallet</p>
              <ul className="wallet-list">
                {wallets.map((w) => (
                  <li key={w.id}>
                    <button type="button" className="wallet-opt" disabled={busy !== null} onClick={() => pick(w.id, w.name)}>
                      {w.icon && <img src={w.icon} alt="" width="20" height="20" />}
                      <span>{w.name}</span>
                      {busy === w.id && <span className="spinner spinner-sm" aria-label="Waiting for the wallet" />}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="pop-line">Use a wallet set to preprod. This page never sees your keys; it asks the wallet to sign.</p>
            </>
          )}
          {err && (
            <p className="field-error" role="alert">
              {err}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
