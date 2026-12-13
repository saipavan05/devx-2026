export const ada = (lovelace: bigint) =>
  (Number(lovelace) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 6 });

export const shortHex = (h: string) => (h.length > 16 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h);

export function countdown(ms: number): string {
  if (ms <= 0) return "ready to apply";
  const s = Math.floor(ms / 1000);
  const [d, h, m] = [Math.floor(s / 86400), Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60)];
  return `${d ? d + "d " : ""}${h || d ? h + "h " : ""}${m}m ${s % 60}s`;
}

export const hexToText = (hex: string) => {
  try {
    return new TextDecoder().decode(Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16)));
  } catch {
    return hex;
  }
};
