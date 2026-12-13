// Decoding of the vault state and Settings datums. State, share arithmetic and
// the limit fields come from the off-chain library (browser-safe vault.ts);
// only what it does not expose (venue credentials, allowed assets, fee
// recipient, the pending proposal) is read here.
import { deserializeDatum } from "@meshsdk/core";
import { decodeSettingsLimits, decodeVaultState, type SettingsLimits, type VaultState } from "devx-2026-off-chain";

export { decodeVaultState, depositShares, withdrawAmounts, type VaultState } from "devx-2026-off-chain";

type PlutusJson = Parameters<typeof decodeSettingsLimits>[0];

/** The library's limit fields plus the lists it leaves as raw data. */
export type VaultSettings = Omit<SettingsLimits, "feeRecipient"> & {
  venues: string[]; // payment credential hashes
  allowedAssets: { policy: string; names: string[] }[];
  feeRecipient: string; // payment credential hash
};

/** Settings UTxO: current value, optional proposal and its earliest apply time. */
export type SettingsView = {
  current: VaultSettings;
  pending: { settings: VaultSettings; applyAfter: bigint } | null;
};

const bytes = (v?: PlutusJson) => v?.bytes ?? "";
const cred = (c?: PlutusJson) => bytes(c?.fields?.[0]);

/** `VaultSettingsDatum { settings }`: Constr 0 [Constr 0 [19 fields]]. */
export function decodeVaultSettings(value: PlutusJson | undefined): VaultSettings {
  if (!value) throw new Error("Not a VaultSettings value");
  const { feeRecipient, ...limits } = decodeSettingsLimits(value);
  const f = value.fields?.[0]?.fields ?? [];
  return {
    ...limits,
    venues: (f[2]?.map ?? []).map((e) => cred(e.k)),
    allowedAssets: (f[3]?.map ?? []).map((e) => ({ policy: bytes(e.k), names: (e.v.list ?? []).map(bytes) })),
    // Enterprise address data: Constr 0 [payment credential, stake option]
    feeRecipient: cred(feeRecipient.fields?.[0]),
  };
}

/** The library's Settings datum: Constr 0 [current, Option next, Option nextApply]. */
export function decodeSettingsView(datumCbor: string): SettingsView {
  const [current, next, nextApply] = deserializeDatum<PlutusJson>(datumCbor).fields ?? [];
  const some = (o?: PlutusJson) => (Number(o?.constructor) === 0 ? o?.fields?.[0] : undefined);
  const n = some(next);
  const a = some(nextApply);
  return {
    current: decodeVaultSettings(current),
    pending: n && a?.int !== undefined ? { settings: decodeVaultSettings(n), applyAfter: BigInt(a.int) } : null,
  };
}
