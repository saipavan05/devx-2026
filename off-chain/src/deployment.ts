// deployments/preprod.json: public data only. The flat fields at the top are
// for readers of the chain; the agent reads `settings`, `vault`, `scriptRefs` and
// `venues` (AGENT_VAULT_PARAMS points at this file).
import type { ScriptRefs } from "./handoff.js";
import type { SettingsDeployment } from "./settings.js";
import type { AssetClass, VaultParams } from "./vault.js";

export type OutRef = { txHash: string; outputIndex: number };

export type MinswapVenue = {
  orderHash: string;
  orderAddress: string;
  lpAsset: AssetClass;
  /** The deployment's reference copy of the order script, for cancels. */
  orderScriptRef: OutRef;
  batcherFee: string;
};

export type SundaeVenue = {
  orderHash: string;
  orderAddress: string;
  orderScriptRef: OutRef;
  poolNft: AssetClass;
  priceNum: string;
  priceDen: string;
  feeBps: string;
  config: string;
  swapModule: string;
  fairnessModule: string;
  budget: string;
};

export type Deployment = {
  network: "preprod";
  vaultAddress: string;
  vaultPolicy: string;
  settingsPolicy: string;
  settingsTokenName: string;
  tokenPolicy: string;
  tokenName: string;
  venueAddresses: string[];

  settings: SettingsDeployment;
  vault: VaultParams;
  scriptRefs: ScriptRefs;
  venues: { minswap: MinswapVenue; sundae: SundaeVenue };

  vaultHash: string;
  stakeAddress: string;
  orderBookHash: string;
  orderBookAddress: string;
  settingsAddress: string;
  settingsUtxo: OutRef;
  /** Settings values at deploy time, numbers as decimal strings. */
  limits: Record<string, string | boolean>;
  firstDeposit: { lovelace: string; token: string; shares: string };
  /** Every transaction of the deployment, by step. */
  txs: Record<string, string>;
  explorer: string;
  deployedAt: string;
};
