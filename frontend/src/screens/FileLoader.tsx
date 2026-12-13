import { useEffect, useRef } from "react";
import { Icon } from "../ui/parts";

/** Load text from a served file on mount (and on request), or from an uploaded file. */
export function FileLoader(p: { url: string; onText: (t: string, source: string) => void; onError: (e: string) => void; onMissing: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const fromUrl = () =>
    fetch(p.url)
      .then((r) => {
        // The dev server answers a missing file with the app's index.html.
        if (r.status === 404 || (r.headers.get("content-type") ?? "").includes("html")) return p.onMissing();
        if (!r.ok) throw new Error(`${p.url}: HTTP ${r.status}`);
        return r.text().then((t) => p.onText(t, p.url));
      })
      .catch((e) => p.onError(String((e as Error).message ?? e)));
  useEffect(() => {
    fromUrl();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.url]);
  return (
    <details className="dev-tools">
      <summary>Load another file</summary>
      <button type="button" className="btn btn-quiet" onClick={() => input.current?.click()}>
        <Icon name="upload" /> Open another file
      </button>
      <input
        ref={input}
        type="file"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          f?.text().then((t) => p.onText(t, f.name), (x) => p.onError(String(x)));
        }}
      />
    </details>
  );
}
