import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, MotionConfig } from "motion/react";
import type { BrowserWallet } from "@meshsdk/core";
import { DEPLOYMENT_URL, PRODUCT_NAME } from "./config";
import { loadDeployment, type Deployment } from "./lib/deployment";
import { loadSaved, proxyMissing, quotaHitAt, selectProvider, type ProviderEnv, type ProviderInfo } from "./lib/provider";
import { parseRedTeam, type RedTeamReport } from "./lib/logs";
import { errorText, loadVault, READ_TIMEOUT_MS, withTimeout, type VaultView } from "./chain/read";
import { Home } from "./screens/Home";
import { Proof, PROOF, type ProofId } from "./screens/Proof";
import { MoneySheet } from "./screens/MoneySheet";
import { WalletButton } from "./screens/WalletButton";
import { ProviderSettings } from "./screens/ProviderSettings";
import { DeploymentLoader } from "./screens/DeploymentLoader";
import { useUnitTests, type UnitTests } from "./screens/Attacks";
import { deploymentExtras, NO_EXTRAS, redTeamExtras, type DeploymentExtras, type RedTeamExtras } from "./ui/sources";
import { loadPools, type Pools } from "./ui/pools";
import { duration } from "./ui/format";
import { Lamp, State } from "./ui/parts";
import { useNow } from "./screens/useNow";
import { useCycle, type CycleRead } from "./story/cycle";
import { parseLimits, type Limits } from "./story/bits";

/** Sections of the home page that a hash may scroll to. */
export const SECTIONS = ["limits", "replay", "break", "if-you-deposit", "share", "proof-cards", "check"] as const;
export type Section = (typeof SECTIONS)[number];

export type Route = { at: "home"; focus?: Section } | { at: "money"; mode: "deposit" | "withdraw" } | { at: "proof"; tab: ProofId };

// Earlier hash names still land somewhere sensible.
const LEGACY: Record<string, string> = {
  vault: "",
  rules: "proof/rules",
  trade: "deposit",
  money: "deposit",
  activity: "proof/log",
  "red-team": "proof/red-team",
  "proof/prices": "proof/live",
  "proof/agent": "proof/log",
  "proof/attacks": "proof/red-team",
};

function routeFromHash(): Route {
  let h = window.location.hash.replace(/^#\/?/, "");
  h = LEGACY[h] ?? h;
  if (h === "deposit" || h === "withdraw") return { at: "money", mode: h };
  if ((SECTIONS as readonly string[]).includes(h)) return { at: "home", focus: h as Section };
  const m = /^proof(?:\/(.+))?$/.exec(h);
  if (m) return { at: "proof", tab: PROOF.some((t) => t.id === m[1]) ? (m[1] as ProofId) : "rules" };
  return { at: "home" };
}

/** Koios's free tier has a daily quota; one shared read every two minutes is plenty for a vault that trades a few times a day. */
const REFRESH_MS = 120_000;
/** After the quota runs out, automatic reads stop for this long; "Read again" still works. */
const QUOTA_BACKOFF_MS = 15 * 60_000;
const REPORT_URL = "/deployments/red-team-preprod.json";

export type Data = { deployment: Deployment; vault: VaultView };
export type ChainRead = { loading: boolean; error: string | null; updatedAt: number | null };
export type Connected = { wallet: BrowserWallet; address: string; name: string; networkId: number | null };
/** The red-team report: undefined while loading, null when it is not served. */
export type RedTeam = { report: RedTeamReport; extras: RedTeamExtras } | null;

/** The limits to show: live from the Settings UTxO, or the deployment file's when that read failed. */
export type ShownLimits = { s: Limits; from: "chain" | "file" } | null;

/** Everything the pages read, gathered by one shared read per refresh. */
export type Live = {
  deployment: Deployment | null;
  extras: DeploymentExtras;
  data: Data | null;
  read: ChainRead;
  pools: Pools | null;
  cycle: CycleRead;
  redTeam: RedTeam | undefined;
  tests: UnitTests;
  limits: ShownLimits;
  now: number;
  retry: () => void;
};

export function App() {
  const [route, setRoute] = useState<Route>(routeFromHash);
  const [deployment, setDeployment] = useState<Deployment | null | undefined>(undefined);
  const [extras, setExtras] = useState<DeploymentExtras>(NO_EXTRAS);
  const [fileLimits, setFileLimits] = useState<Limits | null>(null);
  const [vault, setVault] = useState<VaultView | null>(null);
  const [pools, setPools] = useState<Pools | null>(null);
  const [redTeam, setRedTeam] = useState<RedTeam | undefined>(undefined);
  const [read, setRead] = useState<ChainRead>({ loading: false, error: null, updatedAt: null });
  const [settled, setSettled] = useState(false);
  const [cycleTry, setCycleTry] = useState(0);
  const [wallet, setWallet] = useState<Connected | null>(null);
  const [menuAt, setMenuAt] = useState(0);
  const [providerEnv, setProviderEnv] = useState<ProviderEnv>(() => loadSaved() ?? (import.meta.env as unknown as ProviderEnv));
  const tests = useUnitTests();
  const now = useNow();
  // Where the page was when the money sheet opened over it.
  const lastPage = useRef<Route>(route.at === "money" ? { at: "home" } : route);

  useEffect(() => {
    const on = () => {
      const r = routeFromHash();
      setRoute((prev) => {
        if (r.at === "proof" && (prev.at !== "proof" || r.tab !== prev.tab)) window.scrollTo({ top: 0 });
        if (r.at === "home" && prev.at === "proof" && !r.focus) window.scrollTo({ top: 0 });
        return r;
      });
      if (r.at !== "money") lastPage.current = r;
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const providerInfo = useMemo<{ kind: ProviderInfo["kind"] | null; provider: ProviderInfo["provider"] | null; error: string | null }>(() => {
    try {
      return { ...selectProvider(providerEnv), error: null };
    } catch (e) {
      return { kind: null, provider: null, error: errorText(e) };
    }
  }, [providerEnv]);

  useEffect(() => {
    loadDeployment(import.meta.env).then(setDeployment);
    fetch(DEPLOYMENT_URL)
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (raw) => {
          setExtras(deploymentExtras(raw));
          setFileLimits(parseLimits(raw));
        },
        () => setExtras(NO_EXTRAS),
      );
    fetch(REPORT_URL)
      .then((r) => (r.ok && !(r.headers.get("content-type") ?? "").includes("html") ? r.text() : Promise.reject(new Error("no report"))))
      .then((t) => setRedTeam({ report: parseRedTeam(t), extras: redTeamExtras(t) }))
      .catch(() => setRedTeam(null));
  }, []);

  // One shared read per refresh: the vault first, then the pools, so the first
  // load does not burst the provider.
  const seq = useRef(0);
  const refresh = useCallback(() => {
    const p = providerInfo.provider;
    if (!deployment || !p) return;
    const n = ++seq.current;
    setRead((r) => ({ ...r, loading: true }));
    (async () => {
      const v = await withTimeout(loadVault(p, deployment), READ_TIMEOUT_MS, "the vault");
      if (n !== seq.current) return;
      setVault(v);
      setSettled(true);
      const pl = await withTimeout(loadPools(p, deployment, extras), READ_TIMEOUT_MS, "the pools").catch(
        (e): Pools => ({ minswap: { ok: false, error: errorText(e) }, sundae: { ok: false, error: errorText(e) } }),
      );
      if (n !== seq.current) return;
      setPools(pl);
      setRead({ loading: false, error: null, updatedAt: Date.now() });
    })().then(
      () => setSettled(true),
      (e) => {
        if (n !== seq.current) return;
        setSettled(true);
        setRead((r) => ({ ...r, loading: false, error: errorText(e) }));
      },
    );
  }, [deployment, extras, providerInfo.provider]);

  useEffect(() => {
    setVault(null);
    setPools(null);
    setSettled(false);
    setRead({ loading: false, error: null, updatedAt: null });
    refresh();
    let last = Date.now();
    const due = () => {
      const p = providerInfo.provider;
      const hit = quotaHitAt(p);
      if (document.visibilityState !== "visible" || Date.now() - last < REFRESH_MS - 1000) return;
      if (hit !== null && Date.now() - hit < QUOTA_BACKOFF_MS) return;
      if (proxyMissing(p)) return;
      last = Date.now();
      refresh();
    };
    const t = setInterval(due, REFRESH_MS);
    document.addEventListener("visibilitychange", due);
    return () => (clearInterval(t), document.removeEventListener("visibilitychange", due));
  }, [refresh, providerInfo.provider]);

  // The past trades never change: read them once, after the first vault read, and cache them.
  const venues = useMemo(() => ({ minswap: extras.minswap?.orderAddress ?? null, sundae: extras.sundae?.orderAddress ?? null }), [extras]);
  const cycle = useCycle(settled ? providerInfo.provider : null, deployment ?? null, venues, cycleTry);

  const retry = useCallback(() => {
    refresh();
    if (cycle.error) setCycleTry((n) => n + 1);
  }, [refresh, cycle.error]);

  const data = deployment && vault ? { deployment, vault } : null;
  const limits: ShownLimits = vault?.settings ? { s: vault.settings.current, from: "chain" } : fileLimits ? { s: fileLimits, from: "file" } : null;
  const live: Live = { deployment: deployment ?? null, extras, data, read, pools, cycle, redTeam, tests, limits, now, retry };
  const page = route.at === "money" ? lastPage.current : route;

  const keyed = !!(providerEnv.PROVIDER_KEY ?? "").trim();
  const notice =
    providerInfo.kind === "koios" && read.error && proxyMissing(providerInfo.provider)
      ? "noproxy"
      : providerInfo.kind === "koios" && quotaHitAt(providerInfo.provider) !== null
        ? keyed
          ? "quota-key"
          : "quota"
        : null;

  const chainState = providerInfo.error
    ? { tone: "bad" as const, text: "No provider" }
    : read.error
      ? { tone: "bad" as const, text: "Read failed" }
      : read.updatedAt
        ? { tone: "ok" as const, text: `Read ${duration(now - read.updatedAt)} ago` }
        : deployment === null
          ? { tone: "off" as const, text: "No deployment" }
          : { tone: "off" as const, text: "Reading" };

  const closeSheet = () => {
    const back = lastPage.current;
    const hash = back.at === "proof" ? `#proof/${back.tab}` : "#";
    window.history.pushState(null, "", hash === "#" ? window.location.pathname : hash);
    setRoute(back);
  };

  return (
    <MotionConfig reducedMotion="user">
      <a className="skip" href="#main" onClick={(e) => (e.preventDefault(), document.getElementById("main")?.focus())}>
        Skip to content
      </a>
      <div className="app">
        <header className="bar">
          <div className="bar-inner">
            <a className="brand" href="#" aria-label={`${PRODUCT_NAME}, home`}>
              <svg viewBox="0 0 28 28" width="28" height="28" aria-hidden="true" className="brand-mark">
                <circle cx="14" cy="14" r="11.5" fill="none" stroke="var(--script)" strokeWidth="2" />
                <circle cx="14" cy="14" r="4" fill="var(--agent-mark)" />
              </svg>
              <span className="brand-name">{PRODUCT_NAME}</span>
            </a>
            <nav className="bar-nav" aria-label="Pages">
              <a href="#" aria-current={page.at === "home" ? "page" : undefined}>
                Vault
              </a>
              <a href="#proof/rules" aria-current={page.at === "proof" ? "page" : undefined}>
                Proof
              </a>
            </nav>
            <div className="bar-tools">
              <span className="net" title="This page reads and writes Cardano preprod only">
                Preprod
              </span>
              <button
                type="button"
                className={`fresh fresh-${chainState.tone}`}
                onClick={retry}
                disabled={read.loading || (!data && !read.error)}
                title={read.error ? `The last chain read failed: ${read.error}. Read again.` : "Read the vault again"}
                aria-label={`${read.loading ? "Reading the chain" : chainState.text}. Read the vault again`}
              >
                <Lamp tone={chainState.tone} live={read.loading} />
                <span className="tnum fresh-text">{read.loading ? "Reading" : chainState.text}</span>
              </button>
              {/* On a phone the provider chip shows only when a read failed; the banners also open its menu. */}
              <span className={`bar-prov${chainState.tone === "bad" || notice ? " is-bad" : ""}`}>
                <ProviderSettings env={providerEnv} kind={providerInfo.kind} onChange={setProviderEnv} openAt={menuAt} />
              </span>
              <WalletButton connected={wallet} onConnect={setWallet} onDisconnect={() => setWallet(null)} />
            </div>
          </div>
        </header>

        {(notice === "quota" || notice === "quota-key") && (
          <div className="banner banner-bad" role="status">
            {notice === "quota" ? "Koios's free limit is used up for your network; add a Koios key in the provider menu." : "Koios's limit for this key is used up; try again later or use another key."}{" "}
            <button type="button" className="link-btn" onClick={() => setMenuAt(Date.now())}>
              Open the provider menu
            </button>
          </div>
        )}
        {notice === "noproxy" && (
          <div className="banner banner-bad" role="status">
            This page reads Koios through its own server's <code>/koios</code> proxy, and this host has none. Serve it with <code>just frontend</code> or{" "}
            <code>npm run preview</code> in <code>frontend/</code>.
          </div>
        )}
        {wallet && wallet.networkId !== null && wallet.networkId !== 0 && (
          <div className="banner banner-bad" role="alert">
            Your wallet is on mainnet. This vault is on preprod: switch the wallet's network to preprod, then reconnect.
          </div>
        )}

        <main className="main" id="main" tabIndex={-1}>
          {providerInfo.error && (
            <State kind="error" title="The chain provider is not set up">
              {providerInfo.error}. Open the provider menu at the top to use Koios.
            </State>
          )}
          {deployment === null && (
            <State kind="empty" title="No deployment loaded">
              <p>This page reads a live vault named by a deployment file. Load <code>deployments/preprod.json</code> from a URL or from disk.</p>
              <DeploymentLoader
                onLoad={(d, raw) => {
                  setDeployment(d);
                  setExtras(deploymentExtras(raw));
                  setFileLimits(parseLimits(raw));
                }}
              />
            </State>
          )}

          {page.at === "proof" ? <Proof tab={page.tab} live={live} /> : <Home live={live} focus={page.at === "home" ? page.focus : undefined} wallet={wallet} onConnect={setWallet} />}
        </main>

        <footer className="foot">
          <p>
            Every figure here is read from Cardano preprod through the chain provider, or from this deployment's files, and says which. The vault script, not this page or the
            agent, enforces the limits.
          </p>
        </footer>
      </div>

      {page.at === "home" && route.at !== "money" && <Dock />}

      <AnimatePresence>
        {route.at === "money" && (
          <MoneySheet
            key="sheet"
            mode={route.mode}
            live={live}
            wallet={wallet}
            provider={providerInfo.provider && providerInfo.kind ? { kind: providerInfo.kind, provider: providerInfo.provider } : null}
            onDone={refresh}
            onConnect={setWallet}
            onClose={closeSheet}
          />
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}

/** On a phone, Deposit and Withdraw stay in reach whenever the hero's buttons are off screen. */
function Dock() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const el = document.getElementById("hero-actions");
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setShow(!e!.isIntersecting), { threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div className={`dock${show ? " is-on" : ""}`} aria-hidden={!show}>
      <a className="btn btn-primary" href="#deposit" tabIndex={show ? 0 : -1}>
        Deposit
      </a>
      <a className="btn btn-outline" href="#withdraw" tabIndex={show ? 0 : -1}>
        Withdraw
      </a>
    </div>
  );
}
