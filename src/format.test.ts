import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatDurationMs } from "./format.js";

describe("formatDurationMs", () => {
  it("formats ms, seconds, and minutes", () => {
    assert.equal(formatDurationMs(0), "—");
    assert.equal(formatDurationMs(250), "250ms");
    assert.equal(formatDurationMs(1500), "1.5s");
    assert.equal(formatDurationMs(12_000), "12s");
    assert.equal(formatDurationMs(65_000), "1m 5s");
    assert.equal(formatDurationMs(120_000), "2m");
  });
});
