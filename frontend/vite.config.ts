/// <reference types="vitest" />
import { defineConfig, type Plugin, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { existsSync, mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// Serves files from the rest of the repo, read-only, at fixed paths: the
// deployment file, the red-team report, the final preprod run's decision log
// and the vault validator (the page names its red-team unit tests and their
// lines). Each is copied into dist/ on build when present.
const served: Record<string, string> = {
  "/deployments/preprod.json": resolve(__dirname, "../deployments/preprod.json"),
  "/deployments/red-team-preprod.json": resolve(__dirname, "../deployments/red-team-preprod.json"),
  "/logs/agent-decisions.jsonl": resolve(__dirname, "../off-chain/agent-decisions.jsonl"),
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

export default defineConfig(() => {
  const proxy = koios as unknown as Record<string, ProxyOptions>;
  return {
  server: { proxy },
  preview: { proxy },
  plugins: [react(), ...(process.env.VITEST ? [] : [nodePolyfills()]), deployments()],
  // PROVIDER and PROVIDER_KEY reach the browser bundle; see .env.example.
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
  envPrefix: ["VITE_", "PROVIDER"],
  // strictRequires: @harmoniclabs/cbor has a CommonJS require cycle that the
  // default hoisting orders wrongly, and the built page dies on load.
  build: { chunkSizeWarningLimit: 4000, commonjsOptions: { strictRequires: true } },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
};
});
