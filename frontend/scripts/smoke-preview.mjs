// Builds the page, serves dist/ with `vite preview` on a free port, and loads
// every route in headless Chromium at 1440 and 390 px. Fails on an uncaught
// page error, a blank root, the crash panel, or a page wider than the screen.
//
//   npm run smoke                  build, then check
//   npm run smoke -- --no-build    check the dist/ already built
//   SMOKE_LIVE=1 npm run smoke     let chain reads through (spends provider quota)
//   SMOKE_QUOTA=1 npm run smoke    only the pass where /koios answers 429 "Exceeded Tier Limit"
//                                  and the page must fall back to /blockfrost
//   CHROME=/path/to/chrome         use another Chromium
//
// By default each width is loaded twice, costing no provider quota: once with
// the /koios and /blockfrost proxies blocked (the "chain not read" state) and
// once with both answering 429 "Exceeded Tier Limit", as Koios does when a free
// quota is spent: the page must then switch to its Blockfrost fallback.
//
// The build and the preview server get a dummy BLOCKFROST_KEY (process env wins
// over frontend/.env), so the fallback is configured without any real key, and
// the smoke fails if that key turns up anywhere in dist/.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROUTES = ["", "#position", "#proof/rules", "#proof/live", "#proof/log", "#proof/red-team", "#proof/txs", "#deposit", "#withdraw"];
const WIDTHS = [1440, 390];
// blocked: no chain read lands. quota: /koios answers 429 "Exceeded Tier Limit". live: real reads.
const MODES = process.env.SMOKE_LIVE ? ["live"] : process.env.SMOKE_QUOTA ? ["quota"] : ["blocked", "quota"];
const DIRECT = ["*koios.rest*", "*blockfrost.io*"];
const DUMMY_KEY = "smokeDummyBlockfrostKey7Qx9";
const ENV = { ...process.env, BLOCKFROST_KEY: DUMMY_KEY, BLOCKFROST_URL: "" };
const SETTLE_MS = Number(process.env.SMOKE_WAIT ?? 3000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  if (process.env.CHROME) return existsSync(process.env.CHROME) ? process.env.CHROME : null;
  const cache = join(process.env.HOME ?? "", ".cache/ms-playwright");
  if (!existsSync(cache)) return null;
  const dirs = readdirSync(cache).sort().reverse();
  const shells = dirs.filter((d) => d.startsWith("chromium_headless_shell-")).map((d) => join(cache, d, "chrome-headless-shell-linux64/chrome-headless-shell"));
  const full = dirs.filter((d) => /^chromium-\d+$/.test(d)).map((d) => join(cache, d, "chrome-linux/chrome"));
  return [...shells, ...full].find(existsSync) ?? null;
}

const freePort = () =>
  new Promise((ok, bad) => {
    const s = createServer();
    s.once("error", bad);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

async function waitFor(url, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
    } catch {}
  }
  throw new Error(`nothing answered at ${url}`);
}

/** A minimal DevTools Protocol client over one page target. */
async function openPage(debugPort) {
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find((t) => t.type === "page");
    } catch {}
    if (!target) await sleep(200);
  }
  if (!target) throw new Error("headless Chromium did not open a page");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => (ws.addEventListener("open", r, { once: true }), ws.addEventListener("error", j, { once: true })));
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method) listeners.forEach((f) => f(msg));
  });
  const send = (method, params = {}) =>
    new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  return { send, on: (f) => listeners.push(f), close: () => ws.close() };
}

const probe = (width) => `JSON.stringify((() => {
  const tag = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\\s+/).join(".") : "");
  const scrolls = (e) => { for (let a = e.parentElement; a; a = a.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(a).overflowX)) return true; return false; };
  const over = [...document.querySelectorAll("#root *")].filter((e) => !scrolls(e) && e.getBoundingClientRect().right > ${width} + 1 && ![...e.children].some((c) => c.getBoundingClientRect().right > ${width} + 1));
  const root = document.getElementById("root");
  return {
    children: root ? root.children.length : 0,
    text: root ? root.innerText.trim().length : 0,
    crash: !!document.querySelector(".crash"),
    replay: !!document.querySelector("#replay .steps-c1:not(.is-skel)"),
    crashText: document.querySelector(".crash-detail")?.textContent ?? "",
    source: (() => { const e = document.querySelector(".data-src")?.cloneNode(true); e?.querySelector(".data-src-tip")?.remove(); return e?.textContent.trim() ?? ""; })(),
    scrollWidth: document.documentElement.scrollWidth,
    width: window.innerWidth,
    over: over.slice(0, 3).map((e) => tag(e) + " " + Math.round(e.getBoundingClientRect().right) + "px"),
  };
})())`;

async function filmCheck(page) {
  const ev = async (e) => (await page.send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true })).result.result?.value;
  const opened = await ev(`(() => { const b = document.querySelector("[data-film-open]"); if (!b || b.disabled) return false; b.click(); return true; })()`);
  if (!opened) return "no enabled Watch the trades button";
  await sleep(2500);
  const s = await ev(`JSON.stringify({ beat: document.querySelector(".tf-panel")?.dataset.beat ?? null, stage: !!document.querySelector(".tf-svg, .tf-3d canvas"), lock: document.documentElement.style.overflow })`);
  const o = JSON.parse(s);
  if (!o.beat || !o.stage) return "the modal did not draw";
  if (o.lock !== "hidden") return "the page behind still scrolls";
  await ev(`document.querySelector(".tf-modal").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await sleep(400);
  if (await ev(`!!document.querySelector(".tf-modal")`)) return "Escape did not close it";
  return "ok";
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.includes("--no-build")) {
    console.log("smoke: building");
    const b = spawnSync("npm", ["run", "--silent", "build"], { cwd: root, stdio: "inherit", env: ENV });
    if (b.status !== 0) throw new Error("npm run build failed");
  }
  if (!existsSync(join(root, "dist/index.html"))) throw new Error("dist/index.html is missing: build first");
  // The Blockfrost key stays on the server: no built file may contain it.
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const leaks = walk(join(root, "dist")).filter((f) => readFileSync(f).includes(DUMMY_KEY));
  if (leaks.length) throw new Error(`the Blockfrost key is in the bundle: ${leaks.join(", ")}`);
  console.log("smoke: no Blockfrost key in dist/");

  const port = await freePort();
  const preview = spawn(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "preview", "--port", String(port), "--strictPort", "--host", "127.0.0.1"], {
    cwd: root,
    stdio: "ignore",
    env: ENV,
  });
  const base = `http://127.0.0.1:${port}/`;
  const cleanups = [() => preview.kill()];
  const failures = [];
  try {
    await waitFor(base, 20_000);
    console.log(`smoke: vite preview on ${base}`);

    const chrome = findChrome();
    if (!chrome) {
      // Without a browser, check only that the page and its files are served.
      for (const p of ["", "deployments/preprod.json", "deployments/red-team-preprod.json", "logs/agent-decisions.jsonl", "logs/agent-preprod-live.jsonl"]) {
        const r = await fetch(base + p);
        if (!r.ok) failures.push(`GET /${p} answered ${r.status}`);
      }
      console.log(
        "smoke: NO HEADLESS CHROMIUM FOUND (looked in ~/.cache/ms-playwright; set CHROME=/path/to/chrome).\n" +
          "smoke: only checked that preview serves the page and its files; the page itself was NOT loaded.\n" +
          "smoke: install one with `npx playwright install chromium-headless-shell` for the full check.",
      );
      if (failures.length) throw new Error(failures.join("\n"));
      return;
    }

    const debugPort = await freePort();
    const profile = mkdtempSync(join(tmpdir(), "smoke-chrome-"));
    const browser = spawn(chrome, [`--remote-debugging-port=${debugPort}`, "--headless=new", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
    cleanups.push(() => browser.kill(), () => rmSync(profile, { recursive: true, force: true }));
    const page = await openPage(debugPort);
    cleanups.push(() => page.close());

    let errors = [];
    page.on((msg) => {
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails;
        errors.push(d.exception?.description?.split("\n")[0] ?? d.text);
      }
    });
    await page.send("Runtime.enable");
    await page.send("Page.enable");
    await page.send("Network.enable");
    // The quota pass answers every /koios and /blockfrost request itself; nothing leaves the machine.
    let fallbackAsked = false;
    page.on((msg) => {
      if (msg.method !== "Fetch.requestPaused") return;
      if (msg.params.request.url.includes("/blockfrost/")) fallbackAsked = true;
      page.send("Fetch.fulfillRequest", {
        requestId: msg.params.requestId,
        responseCode: 429,
        responseHeaders: [{ name: "content-type", value: "text/plain" }],
        body: Buffer.from("Exceeded Tier Limit").toString("base64"),
      });
    });

    for (const mode of MODES) {
      if (mode === "live") await page.send("Network.setBlockedURLs", { urls: [] });
      else await page.send("Network.setBlockedURLs", { urls: mode === "blocked" ? ["*/koios/*", "*/blockfrost/*", ...DIRECT] : DIRECT });
      if (mode === "quota") await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/koios/*" }, { urlPattern: "*/blockfrost/*" }] });
      else await page.send("Fetch.disable");
      for (const width of WIDTHS) {
        const mobile = width < 600;
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile });
        for (const route of ROUTES) {
          errors = [];
          fallbackAsked = false;
          await page.send("Page.navigate", { url: "about:blank" });
          await page.send("Page.navigate", { url: base + route });
          await sleep(SETTLE_MS);
          const res = await page.send("Runtime.evaluate", { expression: probe(width), returnByValue: true });
          const p = JSON.parse(res.result.result.value);
          // The trade film opens over the home page and closes on Escape (WebGL or its 2D fallback).
          if (!route) p.film = await filmCheck(page);
          const where = `${mode} ${width}px ${route || "home"}`;
          const bad = [];
          if (errors.length) bad.push(`page error: ${errors.join(" | ")}`);
          if (p.children === 0 || p.text < 40) bad.push("blank root");
          if (p.crash) bad.push(`crash panel: ${p.crashText}`);
          // The replay is drawn from the served run record even when no chain read lands.
          if (!route && !p.replay) bad.push("the replay has no steps");
          if (!route && p.film !== "ok") bad.push(`trade film: ${p.film}`);
          if (!p.source.startsWith("Data: ")) bad.push("no data-source label");
          // Koios's quota is spent and a fallback is configured: the page must have moved to Blockfrost.
          if (mode === "quota" && !route) {
            if (!fallbackAsked) bad.push("no request went to the /blockfrost fallback");
            if (!p.source.includes("Blockfrost (auto)")) bad.push(`the label reads "${p.source}", not Blockfrost (auto)`);
          }
          // A phone viewport widens itself to fit overflowing content, so compare with the set width.
          const wide = Math.max(p.scrollWidth, p.width);
          if (wide > width + 1) bad.push(`page is ${wide}px wide on a ${width}px screen (${p.over.join(", ")})`);
          console.log(`smoke: ${bad.length ? "FAIL" : "ok  "} ${where}${bad.length ? ": " + bad.join("; ") : ""}`);
          failures.push(...bad.map((b) => `${where}: ${b}`));
        }
      }
    }
  } finally {
    for (const f of cleanups.reverse()) {
      try {
        f();
      } catch {}
    }
  }
  if (failures.length) throw new Error(`${failures.length} problem(s):\n${failures.join("\n")}`);
  console.log(`smoke: passed, ${ROUTES.length} routes at ${WIDTHS.join(" and ")} px, chain reads ${MODES.join(" and ")} (quota: Blockfrost fallback taken)`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(`smoke: ${e.message}`);
    process.exit(1);
  },
);
