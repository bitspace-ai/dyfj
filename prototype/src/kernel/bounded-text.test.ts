import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBoundedTextBuffer } from "./bounded-text.ts";

describe("createBoundedTextBuffer", () => {
  it("returns undefined for empty or whitespace-only input", () => {
    const empty = createBoundedTextBuffer(64, " [cut]");
    assert.equal(empty.finish(), undefined);
    assert.equal(empty.truncated, false);

    const spaces = createBoundedTextBuffer(64, " [cut]");
    spaces.append("   \n\t  ");
    assert.equal(spaces.finish(), undefined);
    assert.equal(spaces.truncated, false);
  });

  it("keeps text verbatim up to and including exact maxBytes without truncating", () => {
    const buf = createBoundedTextBuffer(10, "...");
    buf.append("12345");
    buf.append("67890");
    assert.equal(buf.truncated, false);
    assert.equal(buf.finish(), "1234567890");
  });

  it("truncates on UTF-8 boundaries, appends suffix within maxBytes, and ignores subsequent chunks", () => {
    const suffix = "\n… [truncated]";
    const maxBytes = 24;
    const buf = createBoundedTextBuffer(maxBytes, suffix);
    // Multi-byte UTF-8 characters (3 bytes each for '€', 4 bytes for '😀')
    buf.append("€€"); // 6 bytes
    buf.append("😀😀😀"); // +12 bytes -> 18 bytes (still fits <= 24)
    assert.equal(buf.truncated, false);
    buf.append("overflow-text-that-triggers-cut");
    assert.equal(buf.truncated, true);
    buf.append("more-ignored-chunks");

    const out = buf.finish();
    assert.equal(out, "€€" + suffix);
    assert.ok(Buffer.byteLength(out, "utf8") <= maxBytes);
    assert.equal(out.includes("\uFFFD"), false);
  });

  it("handles a single oversized chunk without exceeding maxBytes", () => {
    const suffix = " [cut]";
    const buf = createBoundedTextBuffer(32, suffix);
    buf.append("a".repeat(100_000));
    assert.equal(buf.truncated, true);
    const out = buf.finish();
    assert.ok(out !== undefined);
    assert.equal(Buffer.byteLength(out, "utf8"), 32);
    assert.ok(out.endsWith(suffix));
  });
});
