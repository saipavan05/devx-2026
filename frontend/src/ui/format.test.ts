import { describe, expect, it } from "vitest";
import { bpsPct, changePct, tokenPer1000Ada, count, duration, explorerUrl, fixed, fraction, middle, price, runTimes, toFloat, units, vaultStatus } from "./format";

describe("red-team run times", () => {
  it("names every minute the attempts ran in, not only the report's time", () => {
    const at = (ts: string) => ({ ts });
    expect(runTimes([at("2026-12-11T18:26:30Z"), at("2026-12-11T18:26:31Z"), at("2026-12-11T18:41:32Z")], "2026-12-11T18:41:32Z")).toBe("runs on 11 Dec 2026 at 18:26 and 18:41 UTC");
    expect(runTimes([at("2026-12-11T18:41:30Z")])).toBe("run 11 Dec 2026, 18:41 UTC");
    expect(runTimes([{}], "2026-12-11T18:41:32Z")).toBe("run 11 Dec 2026, 18:41 UTC");
    expect(runTimes([])).toBeNull();
  });
});

describe("amount formatting", () => {
  it("prints base units at fixed decimals, grouped, rounding to nearest", () => {
    expect(units(1_019_458_121n)).toBe("1,019.46");
    expect(units(480_939_997n)).toBe("480.94");
    expect(units(1_019_458_121n, 6)).toBe("1,019.458121");
    expect(units(999_999n, 2)).toBe("1.00");
    expect(units(994_999n, 2)).toBe("0.99");
    expect(units(0n, 2)).toBe("0.00");
    expect(units(-15_722_724n, 2)).toBe("-15.72");
    expect(units(-4_000n, 2)).toBe("0.00");
    expect(units(7_858_121n)).toBe("7.86");
    expect(units(1_000_000_000n, 0)).toBe("1,000");
  });
  it("groups plain counts", () => {
    expect(count(1_000_000_000n)).toBe("1,000,000,000");
    expect(count(7)).toBe("7");
  });
  it("prints basis points and ratios", () => {
    expect(bpsPct(300n)).toBe("3.00%");
    expect(bpsPct(50)).toBe("0.50%");
    expect(price(53n, 100n)).toBe("0.5300");
    expect(price(4_697_236_189n, 9_367_482_466n)).toBe("0.5014");
    expect(price(1n, 0n)).toBe("n/a");
    // the vault on 11 Dec: 480.939997 tUSD / 1,019.458121 ADA = 0.471760...
    expect(price(480_939_997n, 1_019_458_121n)).toBe("0.4718");
    expect(price(2n, 3n, 2)).toBe("0.67");
    expect(tokenPer1000Ada(480_939_997n, 1_019_458_121n)).toBe(471_760_426n);
  });
  it("compares per-share ratios", () => {
    // 1 019.458121 ADA over 10^9 shares against the first deposit's 1 lovelace per share
    expect(changePct(1_019_458_121n, 1_000_000_000n, 1_000_000_000n, 1_000_000_000n)).toBe("+1.95%");
    expect(changePct(99n, 100n, 1n, 1n)).toBe("-1.00%");
    expect(changePct(1n, 0n, 1n, 1n)).toBeNull();
    // Rounds to the nearest basis point: 6.705% is 6.71%, not 6.70%.
    expect(changePct(106_705n, 100_000n, 1n, 1n)).toBe("+6.71%");
    expect(changePct(106_704n, 100_000n, 1n, 1n)).toBe("+6.70%");
  });
  it("bounds a fraction of a limit", () => {
    expect(fraction(0n, 10n)).toBe(0);
    expect(fraction(5n, 10n)).toBe(0.5);
    expect(fraction(15n, 10n)).toBe(1);
    expect(fraction(1n, 0n)).toBe(0);
  });
});

describe("hashes and links", () => {
  it("truncates in the middle and leaves short values alone", () => {
    expect(middle("142ca99b0d7943d76796344cd7b4c76a89e838973dc8137ec06f2aa62824c951#0")).toBe("142ca99b0d…c951#0");
    expect(middle("abc")).toBe("abc");
  });
  it("links a UTxO reference to its transaction", () => {
    expect(explorerUrl("tx", "ab12#3")).toBe("https://preprod.cardanoscan.io/transaction/ab12");
    expect(explorerUrl("address", "addr_test1x")).toBe("https://preprod.cardanoscan.io/address/addr_test1x");
  });
});

describe("duration", () => {
  it("drops zero parts", () => {
    expect(duration(1_800_000)).toBe("30m");
    expect(duration(86_400_000)).toBe("1d");
    expect(duration(90_061_000)).toBe("1d 1h");
    expect(duration(252_000)).toBe("4m 12s");
    expect(duration(3_660_000)).toBe("1h 01m");
    expect(duration(-5)).toBe("0s");
  });
});

describe("vault status", () => {
  const base = { paused: false, pending: 0n, windowEnd: null, haltedUntil: 0n, tradeAfter: 0n };
  const now = 1_000_000;
  it("is ready when the books are closed and nothing blocks the agent", () => {
    const s = vaultStatus(base, now);
    expect(s).toMatchObject({ tone: "ready", deposits: true, withdrawals: true, until: null });
  });
  it("shows the withdrawal window until trade_after", () => {
    expect(vaultStatus({ ...base, tradeAfter: 1_200_000n }, now)).toMatchObject({ tone: "wait", until: 1_200_000 });
  });
  it("closes deposits and withdrawals while legs are out", () => {
    const s = vaultStatus({ ...base, pending: 2n, windowEnd: 1_500_000n }, now);
    expect(s).toMatchObject({ tone: "active", title: "Trade in progress", deposits: false, withdrawals: false, until: 1_500_000 });
    expect(vaultStatus({ ...base, pending: 1n, windowEnd: 900_000n }, now).title).toBe("Trade expired");
  });
  it("puts a halt before an open window, and a pause before both", () => {
    expect(vaultStatus({ ...base, pending: 2n, windowEnd: 1_500_000n, haltedUntil: 2_000_000n }, now).tone).toBe("halt");
    const p = vaultStatus({ ...base, paused: true, haltedUntil: 2_000_000n }, now);
    expect(p).toMatchObject({ tone: "paused", deposits: false, withdrawals: true });
  });
});

describe("tween frames", () => {
  it("formats floats like units, so the last frame matches the exact value", () => {
    expect(fixed(1019.458121, 2)).toBe("1,019.46");
    expect(fixed(0, 2)).toBe("0.00");
    expect(fixed(-15.729, 2)).toBe("-15.73");
    expect(fixed(1000, 0)).toBe("1,000");
    expect(fixed(toFloat(1_019_458_121n), 2)).toBe(units(1_019_458_121n, 2));
    expect(fixed(toFloat(480_939_997n), 2)).toBe(units(480_939_997n, 2));
  });
});
