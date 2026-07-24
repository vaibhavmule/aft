import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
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

  it("rejects a symlink inside root that points outside", () => {
    const base = join(tmpdir(), `aft-ui-root-${process.pid}-${Date.now()}`);
    const pub = join(base, "public");
    const secret = join(base, "secret.txt");
    const link = join(pub, "escape");
    mkdirSync(pub, { recursive: true });
    writeFileSync(secret, "nope");
    try {
      symlinkSync(secret, link);
      assert.ok(!isWithinRoot(pub, link));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
