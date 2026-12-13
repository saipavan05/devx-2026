// The preprod provider for the deploy script, the agent and the scripts:
// Demeter's Blockfrost-compatible port when DEMETER_BLOCKFROST_URL and
// DEMETER_BLOCKFROST_KEY are set (in off-chain/.env), otherwise keyless Koios.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";

export const KOIOS_PREPROD = "https://preprod.koios.rest/api/v1";

/** off-chain/.env, without overriding what the shell already set. */
export function loadOffChainEnv(): void {
  const path = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(path)) loadDotenv({ path, override: false, quiet: true } as never);
}

/** Koios, plus the Blockfrost-style `blocks/latest` that `chainTime` reads. */
export class Koios extends KoiosProvider {
  constructor() {
    super("preprod" as never);
  }

  override async get(url: string): Promise<any> {
    if (url === "blocks/latest") {
      const r = await fetch(`${KOIOS_PREPROD}/tip`, { headers: { accept: "application/json" } });
      if (!r.ok) throw new Error(`Koios tip: HTTP ${r.status}`);
      const [tip] = (await r.json()) as { block_time: number; abs_slot: number; block_height: number }[];
      return { time: tip!.block_time, slot: tip!.abs_slot, height: tip!.block_height };
    }
    return super.get(url);
  }
}

/** A Blockfrost-compatible API at `url`, the key sent as `project_id`. */
export function blockfrostAt(url: string, key: string): BlockfrostProvider {
  const provider = new BlockfrostProvider(url.replace(/\/+$/, ""));
  // Mesh sends a header only for blockfrost.io; this port takes the same one.
  (provider as unknown as { _axiosInstance: { defaults: { headers: { common: Record<string, string> } } } })
    ._axiosInstance.defaults.headers.common.project_id = key;
  return provider;
}

export type PreprodProvider = { provider: BlockfrostProvider | KoiosProvider; kind: "demeter" | "blockfrost" | "koios" };

export function preprodProvider(env = process.env): PreprodProvider {
  const url = (env.DEMETER_BLOCKFROST_URL ?? "").trim();
  const key = (env.DEMETER_BLOCKFROST_KEY ?? "").trim();
  if (url && key) return { provider: blockfrostAt(url, key), kind: "demeter" };
  if (env.PROVIDER === "blockfrost") {
    if (!env.PROVIDER_KEY) throw new Error("PROVIDER=blockfrost needs PROVIDER_KEY");
    return { provider: new BlockfrostProvider(env.PROVIDER_KEY), kind: "blockfrost" };
  }
  return { provider: new Koios(), kind: "koios" };
}
