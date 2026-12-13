import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, MotionConfig } from "motion/react";
import { Position } from "./screens/Position";
import { useCalm } from "./ui/calm";
import type { BrowserWallet, IFetcher } from "@meshsdk/core";
import { DEPLOYMENT_URL, PRODUCT_NAME } from "./config";
import { loadDeployment, type Deployment } from "./lib/deployment";
import { blockfrostProvider, failover, koiosProvider, proxyMissing, quotaHitAt, type ProviderKind } from "./lib/provider";
import { parseRedTeam, type RedTeamReport } from "./lib/logs";
import { errorText, loadVault, READ_TIMEOUT_MS, withTimeout, type VaultView } from "./chain/read";
import { Home } from "./screens/Home";
import { Proof, PROOF, type ProofId } from "./screens/Proof";
import { MoneySheet } from "./screens/MoneySheet";
import { WalletButton } from "./screens/WalletButton";
import { DeploymentLoader } from "./screens/DeploymentLoader";
import { useUnitTests, type UnitTests } from "./screens/Attacks";
import { deploymentExtras, NO_EXTRAS, redTeamExtras, type DeploymentExtras, type RedTeamExtras } from "./ui/sources";
import { loadPools, type Pools } from "./ui/pools";
import { duration } from "./ui/format";
import { Lamp, State } from "./ui/parts";
import { useNow } from "./screens/useNow";
import { useCycle, type CycleRead } from "./story/cycle";
import { LATEST } from "./story/record";
import { parseLimits, type Limits } from "./story/bits";

/** Sections of the home page that a hash may scroll to. */
export const SECTIONS = ["limits", "replay", "break", "if-you-deposit", "proof-cards", "check"] as const;
export type Section = (typeof SECTIONS)[number];

export type Route = { at: "home"; focus?: Section } | { at: "position" } | { at: "money"; mode: "deposit" | "withdraw" } | { at: "proof"; tab: ProofId };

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
  if (h === "position" || h === "share") return { at: "position" };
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
  /** The 11 Dec trades: the film and the history. */
  cycle: CycleRead;
  /** The latest trades (13 Dec): the hero's replay and the agent's last decision. */
  latest: CycleRead;
  redTeam: RedTeam | undefined;
  tests: UnitTests;
  limits: ShownLimits;
  now: number;
  retry: () => void;
  /** The shared chain provider, for the hero's one read of a newly seen transaction. */
  provider: IFetcher | null;
};

export function App() {
  const calm = useCalm();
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
  const [source, setSource] = useState<ProviderKind>("koios");
  const tests = useUnitTests();
  const now = useNow();
  // Where the page was when the money sheet opened over it.
  const lastPage = useRef<Route>(route.at === "money" ? { at: "home" } : route);

  useEffect(() => {
    const on = () => {
      const r = routeFromHash();
      setRoute((prev) => {
        if (r.at === "proof" && (prev.at !== "proof" || r.tab !== prev.tab)) window.scrollTo({ top: 0 });
        if (r.at === "position" && prev.at !== "position") window.scrollTo({ top: 0 });
        if (r.at === "home" && prev.at !== "home" && !r.focus) window.scrollTo({ top: 0 });
        return r;
      });
      if (r.at !== "money") lastPage.current = r;
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  // Koios first; Blockfrost takes over by itself when Koios's free limit is spent or it fails.
  const providerInfo = useMemo(() => {
    const koios = koiosProvider();
    return { koios, ...failover(koios, __HAS_BLOCKFROST__ ? blockfrostProvider() : null, setSource) };
  }, []);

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
  const latest = useCycle(settled ? providerInfo.provider : null, deployment ?? null, venues, cycleTry, LATEST);

  const retry = useCallback(() => {
    refresh();
    if (cycle.error || latest.error) setCycleTry((n) => n + 1);
  }, [refresh, cycle.error, latest.error]);

  const data = deployment && vault ? { deployment, vault } : null;
  const limits: ShownLimits = vault?.settings ? { s: vault.settings.current, from: "chain" } : fileLimits ? { s: fileLimits, from: "file" } : null;
  const live: Live = { deployment: deployment ?? null, extras, data, read, pools, cycle, latest, redTeam, tests, limits, now, retry, provider: providerInfo.provider };
  const page = route.at === "money" ? lastPage.current : route;

  // A notice only when no source can answer: Koios is down and there is no fallback, or the fallback failed too.
  const notice =
    source === "blockfrost"
      ? read.error
        ? "both"
        : null
      : read.error && proxyMissing(providerInfo.koios)
        ? "noproxy"
        : quotaHitAt(providerInfo.koios) !== null
          ? "quota"
          : null;

  const chainState = read.error
      ? { tone: "bad" as const, text: "Read failed" }
      : read.updatedAt
        ? { tone: "ok" as const, text: `Read ${duration(now - read.updatedAt)} ago` }
        : deployment === null
          ? { tone: "off" as const, text: "No deployment" }
          : { tone: "off" as const, text: "Reading" };

  const closeSheet = () => {
    const back = lastPage.current;
    const hash = back.at === "proof" ? `#proof/${back.tab}` : back.at === "position" ? "#position" : "#";
    window.history.pushState(null, "", hash === "#" ? window.location.pathname : hash);
    setRoute(back);
  };

  return (
    <MotionConfig reducedMotion={calm ? "always" : "never"}>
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
              <a href="#position" aria-current={page.at === "position" ? "page" : undefined}>
                Your position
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
              <WalletButton connected={wallet} onConnect={setWallet} onDisconnect={() => setWallet(null)} />
            </div>
          </div>
        </header>

        {notice === "quota" && (
          <div className="banner banner-bad" role="status">
            Koios's free limit is used up for your network, and this server has no fallback. A Blockfrost key in <code>frontend/.env</code> (<code>BLOCKFROST_KEY</code>) lets
            the page switch to Blockfrost by itself.
          </div>
        )}
        {notice === "both" && (
          <div className="banner banner-bad" role="status">
            Koios could not be read just now (its free limit may be used up), and the Blockfrost fallback could not read the chain either. Try again later.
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

          {page.at === "proof" ? <Proof tab={page.tab} live={live} /> : page.at === "position" ? <Position live={live} wallet={wallet} onConnect={setWallet} /> : <Home live={live} focus={page.at === "home" ? page.focus : undefined} />}
        </main>

        <footer className="foot">
          <p>
            Every figure here is read from Cardano preprod through Koios (or Blockfrost, if Koios's free limit is reached), or from this deployment's files, and says which. The vault script, not this page or the
            agent, enforces the limits.
          </p>
        </footer>
      </div>

      {page.at === "home" && route.at !== "money" && <Dock />}

      <div className="corner">
      <p className="data-src" tabIndex={0} aria-describedby="data-src-tip">
        Data: {source === "koios" ? "Koios" : "Blockfrost (auto)"}
        <span role="tooltip" id="data-src-tip" className="data-src-tip">
          Reads from Koios. If Koios's free limit is reached, it switches to Blockfrost automatically.
        </span>
      </p>
      </div>

      <AnimatePresence>
        {route.at === "money" && (
          <MoneySheet
            key="sheet"
            mode={route.mode}
            live={live}
            wallet={wallet}
            provider={providerInfo}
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
