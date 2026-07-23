import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { isWithinRoot } from "./ui.js";

describe("isWithinRoot", () => {
  const root = "/Users/x/.aft-ui-public";

  it("allows the root itself and files inside it", () => {
    assert.ok(isWithinRoot(root, root));
    assert.ok(isWithinRoot(root, join(root, "index.html")));
    assert.ok(isWithinRoot(root, join(root, "assets", "app.js")));
  });

  it("rejects literal .. traversal outside root", () => {
    assert.ok(!isWithinRoot(root, join(root, "..", "..", "etc", "passwd")));
  });

  it("rejects a sibling directory that merely shares a name prefix", () => {
    // e.g. root "/a/public" vs a crafted path "/a/public-evil/secret" —
    // startsWith(root) without a separator would wrongly allow this.
    assert.ok(!isWithinRoot("/a/public", "/a/public-evil/secret"));
  });
});
