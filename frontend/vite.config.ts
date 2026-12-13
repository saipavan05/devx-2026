/// <reference types="vitest" />
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { existsSync, mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// Serves files from the rest of the repo, read-only, at fixed paths: the
// deployment file, the red-team report, the agent's decision logs (the final
// 11 Dec run, and the live run that reached 13 Dec) and the vault validator (the page names its red-team unit tests and their
// lines). Each is copied into dist/ on build when present.
const served: Record<string, string> = {
  "/deployments/preprod.json": resolve(__dirname, "../deployments/preprod.json"),
  "/deployments/red-team-preprod.json": resolve(__dirname, "../deployments/red-team-preprod.json"),
  "/logs/agent-decisions.jsonl": resolve(__dirname, "../off-chain/agent-decisions.jsonl"),
  "/logs/agent-preprod-live.jsonl": resolve(__dirname, "../off-chain/agent-preprod-live.jsonl"),
  "/source/vault.ak": resolve(__dirname, "../on-chain/validators/vault.ak"),
};

function deployments(): Plugin {
  // Dev serves the repo's files; preview serves dist/'s copies, with the same content types.
  const serve = (use: (path: string, f: (req: unknown, res: { setHeader: (k: string, v: string) => void; end: (b: Buffer) => void }, next: () => void) => void) => void, from: (path: string, file: string) => string) => {
    for (const [path, file] of Object.entries(served)) {
      use(path, (_req, res, next) => {
        const f = from(path, file);
        if (!existsSync(f)) return next();
        res.setHeader("content-type", path.endsWith(".json") ? "application/json" : "text/plain; charset=utf-8");
        res.end(readFileSync(f));
      });
    }
  };
  return {
    name: "deployments-file",
    configureServer(server) {
      serve((p, f) => server.middlewares.use(p, f as never), (_p, file) => file);
    },
    configurePreviewServer(server) {
      serve((p, f) => server.middlewares.use(p, f as never), (p) => resolve(__dirname, "dist" + p));
    },
    closeBundle() {
      for (const [path, file] of Object.entries(served)) {
        if (!existsSync(file)) continue;
        const out = resolve(__dirname, "dist" + path);
        mkdirSync(dirname(out), { recursive: true });
        copyFileSync(file, out);
      }
    },
  };
}

// Koios answers browser POSTs without an Access-Control-Allow-Origin header, so
// the page reaches it through this server, same-origin. An empty bearer token
// (keyless use) is dropped; a real key passes through.
const koios = {
  "/koios": {
    target: "https://preprod.koios.rest",
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/koios/, ""),
    configure: (proxy: { on: (e: "proxyReq", f: (req: { getHeader: (n: string) => unknown; removeHeader: (n: string) => void }) => void) => void }) =>
      proxy.on("proxyReq", (req) => {
        if (/^Bearer\s*(undefined)?$/.test(String(req.getHeader("authorization") ?? ""))) req.removeHeader("authorization");
      }),
  },
};

// The Blockfrost fallback. BLOCKFROST_KEY and BLOCKFROST_URL are read here, on
// the server, and never reach the page: the proxy adds the project id to each
// request. The page learns only whether a fallback exists (__HAS_BLOCKFROST__).
function blockfrost(key: string, url: string) {
  return {
    "/blockfrost": {
      target: url,
      changeOrigin: true,
      rewrite: (p: string) => p.replace(/^\/blockfrost/, ""),
      headers: { project_id: key },
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, "");
  const bfKey = (env.BLOCKFROST_KEY ?? "").trim();
  const bfUrl = (env.BLOCKFROST_URL ?? "").trim().replace(/\/+$/, "") || "https://cardano-preprod.blockfrost.io/api/v0";
  const proxy = { ...koios, ...(bfKey ? blockfrost(bfKey, bfUrl) : {}) } as unknown as Record<string, ProxyOptions>;
  return {
  server: { proxy },
  preview: { proxy },
  define: { __HAS_BLOCKFROST__: JSON.stringify(Boolean(bfKey)) },
  plugins: [react(), ...(process.env.VITEST ? [] : [nodePolyfills()]), deployments()],
  // The linked off-chain package has its own node_modules; share one Mesh copy.
  resolve: {
    alias: {
      // The package exports only its browser-safe index; the vault builders live in handoff.
      "devx-2026-off-chain/handoff": resolve(__dirname, "../off-chain/dist/handoff.js"),
      "vite-plugin-node-polyfills/shims": resolve(__dirname, "node_modules/vite-plugin-node-polyfills/shims"),
      "@meshsdk/core": resolve(__dirname, "node_modules/@meshsdk/core"),
      "@contracts-library/meshjs": resolve(__dirname, "../off-chain/node_modules/@contracts-library/meshjs"),
    },
  },
  // Only VITE_ variables reach the page; provider keys stay on the server.
  envPrefix: ["VITE_"],
  // strictRequires: @harmoniclabs/cbor has a CommonJS require cycle that the
  // default hoisting orders wrongly, and the built page dies on load.
  build: { chunkSizeWarningLimit: 4000, commonjsOptions: { strictRequires: true } },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
};
});
