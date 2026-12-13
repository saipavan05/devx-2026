import { useEffect, useRef, useState } from "react";
import { save, type ProviderEnv, type ProviderKind } from "../lib/provider";
import { Icon } from "../ui/parts";

const NAMES: Record<ProviderKind, string> = { koios: "Koios", blockfrost: "Blockfrost" };

/**
 * The chain provider, in a menu off the top bar. The page offers Koios, with
 * an optional key; a Blockfrost key still works from frontend/.env. The
 * choice is saved in this browser's localStorage only.
 */
export function ProviderSettings({
  env,
  kind: active,
  onChange,
  openAt = 0,
}: {
  env: ProviderEnv;
  kind: ProviderKind | null;
  onChange: (e: ProviderEnv) => void;
  /** Opens the menu with the key field focused when this changes (from a "limit used up" notice). */
  openAt?: number;
}) {
  const [open, setOpen] = useState(false);
  const keyField = useRef<HTMLInputElement>(null);
  const focusKey = useRef(false);
  useEffect(() => {
    if (!openAt) return;
    focusKey.current = true;
    setOpen(true);
    window.scrollTo({ top: 0 });
  }, [openAt]);
  useEffect(() => {
    if (!open || !focusKey.current) return;
    focusKey.current = false;
    keyField.current?.focus();
  }, [open]);
  const [key, setKey] = useState(active === "koios" ? (env.PROVIDER_KEY ?? "") : "");
  const box = useRef<HTMLDivElement>(null);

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

  const apply = () => {
    const next = { PROVIDER: "koios", PROVIDER_KEY: key.trim(), PROVIDER_URL: "" };
    save(next);
    onChange(next);
    setOpen(false);
  };

  return (
    <div className="pop" ref={box}>
      <button type="button" className={`chip chip-btn${active ? "" : " chain-bad"}`} aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} title="Chain provider">
        <span className="prov-name">{active ? NAMES[active] : "No provider"}</span>
        <Icon name="chevron" />
      </button>
      {open && (
        <form
          className="pop-panel pop-form"
          aria-label="Chain provider"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <p className="pop-title">Chain provider</p>
          <p className="pop-line">
            {active === "blockfrost"
              ? "This page is reading through Blockfrost, set in frontend/.env. Saving here switches it to Koios."
              : "Koios, the public preprod endpoint. It works without a key; a free Koios key raises its rate limit."}
          </p>
          <label className="field">
            <span>Koios key (optional)</span>
            <input ref={keyField} type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <button type="submit" className="btn btn-primary btn-block">
            Use Koios
          </button>
          <p className="pop-line">The key stays in this browser (localStorage) and is sent only to the provider.</p>
        </form>
      )}
    </div>
  );
}
