import { describe, expect, it } from "vitest";
import { DEFAULT_VAULT } from "./config.js";
import { booksClosed, booksDecision, booksOf } from "./books.js";
import type { VaultView } from "./types.js";

const END = 1_000_000n;
const v = (over: Partial<VaultView>): VaultView => ({ ...DEFAULT_VAULT, windowEnd: END, ...over });

describe("books", () => {
  it("counts live legs as pending minus returned", () => {
    expect(booksOf(v({ pending: 2n, returned: 1n, placed: 2n }))).toEqual({ placed: 2n, returned: 1n, pending: 2n, live: 1n });
    expect(booksClosed(v({ pending: 0n }))).toBe(true);
  });
  it("does nothing when closed and clean", () => {
    expect(booksDecision(v({}), 0n)).toBeNull();
  });
  it("merges stray returns when closed", () => {
    expect(booksDecision(v({ pending: 0n, returned: 1n }), 0n)?.kind).toBe("merge");
  });
  it("waits inside the window, merging what has come back", () => {
    expect(booksDecision(v({ pending: 2n }), END - 1n)?.kind).toBe("none");
    expect(booksDecision(v({ pending: 2n, returned: 1n }), END - 1n)?.kind).toBe("merge");
  });
  it("cancels live legs at the window end", () => {
    expect(booksDecision(v({ pending: 2n, returned: 1n }), END)).toMatchObject({ kind: "cancel", live: 1n, returned: 1n });
    expect(booksDecision(v({ pending: 2n }), END + 5n)).toMatchObject({ kind: "cancel", live: 2n });
  });
  it("merges once every leg is back after the window end", () => {
    expect(booksDecision(v({ pending: 2n, returned: 2n }), END + 1n)).toMatchObject({ kind: "merge", returned: 2n });
  });
});
