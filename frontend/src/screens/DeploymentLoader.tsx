import { useRef, useState } from "react";
import { parseDeploymentText, type Deployment } from "../lib/deployment";
import { Icon } from "../ui/parts";

/** Load a deployment file from a URL or from disk; hands back the parsed file and its raw JSON. */
export function DeploymentLoader({ onLoad }: { onLoad: (d: Deployment, raw: unknown) => void }) {
  const [url, setUrl] = useState("/deployments/preprod.json");
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const use = (text: string) => {
    const d = parseDeploymentText(text);
    if (!d) return setErr("That is not a usable deployment file: it needs the vault address, policies and token.");
    setErr(null);
    onLoad(d, JSON.parse(text));
  };
  const fromUrl = () =>
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(use, (e) => setErr(`Could not fetch ${url}: ${(e as Error).message}`));
  return (
    <div className="loader">
      <form
        className="loader-row"
        onSubmit={(e) => {
          e.preventDefault();
          fromUrl();
        }}
      >
        <label className="sr-only" htmlFor="dep-url">
          Deployment file URL
        </label>
        <input id="dep-url" value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} />
        <button type="submit" className="btn btn-outline">
          Load URL
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => input.current?.click()}>
          <Icon name="upload" /> Open file
        </button>
      </form>
      <input ref={input} type="file" accept=".json,application/json" hidden onChange={(e) => e.target.files?.[0]?.text().then(use)} />
      {err && (
        <p className="field-error" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}
