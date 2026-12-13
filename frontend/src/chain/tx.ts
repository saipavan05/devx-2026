import type { BrowserWallet } from "@meshsdk/core";
import { HandoffVault, VaultSettingsInstance } from "devx-2026-off-chain/handoff";
import { depositShares, MIN_SHARES, withdrawAllowed, type Reserves } from "devx-2026-off-chain";
import type { Deployment } from "../lib/deployment";
import type { ProviderInfo } from "../lib/provider";

export const ADA = 1_000_000n;

export const cardanoscanTx = (hash: string) => `https://preprod.cardanoscan.io/transaction/${hash}`;

/** tUSD that goes in with `da` lovelace at the pool's ratio, rounded up. */
export function tokenForDeposit(r: Reserves, da: bigint): bigint {
  if (r.a === 0n || r.u === 0n) return 0n;
  return (da * r.u + r.a - 1n) / r.a;
}

/** Whole ADA typed by the user to lovelace; null when it is not a number. */
export function parseAda(text: string): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!m) return null;
  return BigInt(m[1]!) * ADA + BigInt((m[2] ?? "").padEnd(6, "0") || "0");
}

export type DepositCheck = { ok: true; du: bigint; shares: bigint } | { ok: false; why: string };

/** Check a deposit against the minimum and cap, and price it at the pool's ratio. */
export function checkDeposit(
  da: bigint | null,
  r: Reserves,
  shares: bigint,
  min: bigint,
  cap: bigint,
): DepositCheck {
  if (da === null || da <= 0n) return { ok: false, why: "Enter an ADA amount." };
  if (da < min) return { ok: false, why: `The minimum deposit is ${(min / ADA).toLocaleString("en-US")} ADA.` };
  if (r.a + da > cap) return { ok: false, why: `The deposit cap is ${(cap / ADA).toLocaleString("en-US")} ADA.` };
  if (shares === 0n && da < MIN_SHARES) return { ok: false, why: `The first deposit must be at least ${(MIN_SHARES / ADA).toLocaleString("en-US")} ADA.` };
  const du = tokenForDeposit(r, da);
  return { ok: true, du, shares: depositShares(shares, r, da, du) };
}

/** Why the vault would refuse burning `burn` of `shares`; null when it accepts. */
export function withdrawBlocker(burn: bigint, shares: bigint): string | null {
  if (burn <= 0n) return "Enter a number of shares.";
  if (burn > shares) return `More than the ${shares.toLocaleString("en-US")} shares outstanding.`;
  if (!withdrawAllowed(shares, burn)) return `Withdraw all ${shares.toLocaleString("en-US")} shares, or leave at least ${MIN_SHARES.toLocaleString("en-US")} outstanding.`;
  return null;
}

/** The library's vault for this deployment, paid for by the connected wallet. */
export async function openVault(d: Deployment, p: ProviderInfo, wallet: BrowserWallet): Promise<HandoffVault> {
  if (!d.vault || !d.settings) throw new Error("The deployment has no vault and settings parameters");
  const ctx = { provider: p.provider, network: "preprod" as const, wallet };
  const vault = new HandoffVault(ctx, d.vault, new VaultSettingsInstance(ctx, d.settings));
  if (d.scriptRefs) await vault.useScriptRefs(d.scriptRefs);
  return vault;
}

type Built = { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string };

/** Sign with the wallet and submit; returns the transaction hash. */
export async function sendBuilt(built: Built): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

export async function deposit(v: HandoffVault, da: bigint, du: bigint): Promise<string> {
  return sendBuilt(await v.deposit(da, du));
}

export async function withdraw(v: HandoffVault, burn: bigint): Promise<string> {
  return sendBuilt(await v.withdraw(burn));
}
