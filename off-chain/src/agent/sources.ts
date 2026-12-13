// Fetching: the only module here that touches the network. Parsing lives in parse.ts.
import {
  fromKoios,
  MINSWAP_LP,
  parseBookOrders,
  parseMinswapPool,
  parseSundaePool,
  SUNDAE_POOL_NFT,
  type KoiosUtxo,
} from "./parse.js";
import type { PlutusJson, RawUtxo, Snapshot, VaultView } from "./types.js";

export const DEFAULT_KOIOS = "https://preprod.koios.rest/api/v1";
/** `order_book` script hash from blueprint/plutus.json. */
export const DEFAULT_ORDER_BOOK_HASH = "489fd3a6541c0f01ad20d83bd921becd14e9143083710ddb2cdfc68c";

export interface MarketSource {
  utxosWithAsset(policy: string, name: string): Promise<RawUtxo[]>;
  /** UTxOs at a script payment credential (the order book). */
  utxosAtScript(hash: string): Promise<RawUtxo[]>;
}

export class KoiosSource implements MarketSource {
  constructor(private readonly base = DEFAULT_KOIOS, private readonly key?: string) {}

  private async post(path: string, body: unknown): Promise<KoiosUtxo[]> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.key) headers.authorization = `Bearer ${this.key}`;
    const r = await fetch(`${this.base}/${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`Koios ${path}: HTTP ${r.status}`);
    return (await r.json()) as KoiosUtxo[];
  }

  async utxosWithAsset(policy: string, name: string) {
    return (await this.post("asset_utxos", { _asset_list: [[policy, name]], _extended: true })).map(fromKoios);
  }
  async utxosAtScript(hash: string) {
    return (await this.post("credential_utxos", { _payment_credentials: [hash], _extended: true })).map(fromKoios);
  }
}

type BfUtxo = {
  tx_hash: string;
  output_index: number;
  address?: string;
  amount: { unit: string; quantity: string }[];
  inline_datum: string | null;
};

/** Blockfrost (PROVIDER=blockfrost): datums arrive as CBOR and are decoded with Mesh. */
export class BlockfrostSource implements MarketSource {
  constructor(private readonly key: string, private readonly base = "https://cardano-preprod.blockfrost.io/api/v0") {}

  private async get<T>(path: string): Promise<T> {
    const r = await fetch(`${this.base}${path}`, { headers: { project_id: this.key } });
    // An address or asset never seen on chain is a 404, not an error.
    if (r.status === 404) return [] as T;
    if (!r.ok) throw new Error(`Blockfrost ${path}: HTTP ${r.status}`);
    return (await r.json()) as T;
  }

  private async toRaw(u: BfUtxo, address: string): Promise<RawUtxo> {
    const { deserializeDatum } = await import("@meshsdk/core");
    return {
      ref: { txHash: u.tx_hash, index: u.output_index },
      address: u.address ?? address,
      lovelace: BigInt(u.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
      assets: u.amount
        .filter((a) => a.unit !== "lovelace")
        .map((a) => ({ policy: a.unit.slice(0, 56), name: a.unit.slice(56), quantity: BigInt(a.quantity) })),
      datum: u.inline_datum ? (deserializeDatum(u.inline_datum) as PlutusJson) : null,
      spent: false,
    };
  }

  async utxosWithAsset(policy: string, name: string) {
    const unit = policy + name;
    const holders = await this.get<{ address: string }[]>(`/assets/${unit}/addresses`);
    const out: RawUtxo[] = [];
    for (const h of holders) {
      for (const u of await this.get<BfUtxo[]>(`/addresses/${h.address}/utxos/${unit}`)) out.push(await this.toRaw(u, h.address));
    }
    return out;
  }
  async utxosAtScript(): Promise<RawUtxo[]> {
    // Blockfrost lists by address, not credential; set ORDER_BOOK_ADDRESS to use it.
    const address = process.env.ORDER_BOOK_ADDRESS;
    if (!address) return [];
    const out: RawUtxo[] = [];
    for (const u of await this.get<BfUtxo[]>(`/addresses/${address}/utxos`)) out.push(await this.toRaw(u, address));
    return out;
  }
}

/** Demeter when its Blockfrost-compatible port is set (unless AGENT_MARKET=koios), as the chain provider. */
export function sourceFromEnv(env = process.env): MarketSource {
  const demeter = (env.DEMETER_BLOCKFROST_URL ?? "").trim().replace(/\/+$/, "");
  if (demeter && env.DEMETER_BLOCKFROST_KEY && env.AGENT_MARKET !== "koios") return new BlockfrostSource(env.DEMETER_BLOCKFROST_KEY.trim(), demeter);
  if (env.PROVIDER === "blockfrost") {
    if (!env.PROVIDER_KEY) throw new Error("PROVIDER=blockfrost needs PROVIDER_KEY");
    return new BlockfrostSource(env.PROVIDER_KEY);
  }
  return new KoiosSource(env.KOIOS_URL || DEFAULT_KOIOS, env.KOIOS_KEY || undefined);
}

/** Read both pools and the order book, and join them with the vault view. */
export async function readSnapshot(
  src: MarketSource,
  vault: VaultView,
  now: bigint,
  orderBookHash = DEFAULT_ORDER_BOOK_HASH,
  tusd?: { policy: string; name: string },
): Promise<Snapshot> {
  const [ms, sd, ob] = await Promise.all([
    src.utxosWithAsset(MINSWAP_LP.policy, MINSWAP_LP.name),
    src.utxosWithAsset(SUNDAE_POOL_NFT.policy, SUNDAE_POOL_NFT.name),
    src.utxosAtScript(orderBookHash),
  ]);
  return { now, vault, minswap: parseMinswapPool(ms), sundae: parseSundaePool(sd), orders: parseBookOrders(ob, tusd) };
}
