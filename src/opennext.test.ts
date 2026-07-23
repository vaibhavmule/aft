import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveOpenNextOutput } from "./opennext.js";

describe("resolveOpenNextOutput", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "aft-opennext-"));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  function makeAssets(root: string) {
    const assetsDir = join(root, "assets");
    mkdirSync(join(assetsDir, "_next", "static"), { recursive: true });
    writeFileSync(join(assetsDir, "_next", "static", "chunk.js"), "x");
    mkdirSync(join(assetsDir, "images"), { recursive: true });
    writeFileSync(join(assetsDir, "images", "logo.png"), "x");
    writeFileSync(join(assetsDir, "favicon.ico"), "x");
  }

  it("throws when .open-next is missing", () => {
    assert.throws(() => resolveOpenNextOutput(cwd), /OpenNext output not found/);
  });

  it("throws when assets/ is missing", () => {
    mkdirSync(join(cwd, ".open-next"));
    assert.throws(() => resolveOpenNextOutput(cwd), /Missing \.open-next\/assets/);
  });

  it("throws when no server function directory is found", () => {
    const root = join(cwd, ".open-next");
    makeAssets(root);
    assert.throws(
      () => resolveOpenNextOutput(cwd),
      /Missing OpenNext server function/,
    );
  });

  it("resolves the current server-functions/default layout", () => {
    const root = join(cwd, ".open-next");
    makeAssets(root);
    mkdirSync(join(root, "server-functions", "default"), { recursive: true });
    writeFileSync(join(root, "server-functions", "default", "index.mjs"), "x");

    const out = resolveOpenNextOutput(cwd);
    assert.equal(out.serverDir, join(root, "server-functions", "default"));
    assert.equal(out.cacheDir, null);
    assert.equal(out.imageDir, null);
    assert.equal(out.revalidationDir, null);
    assert.deepEqual(out.publicBehaviors.sort(), ["/favicon.ico", "/images/*"]);
  });

  it("falls back to the legacy server-function layout", () => {
    const root = join(cwd, ".open-next");
    makeAssets(root);
    mkdirSync(join(root, "server-function"), { recursive: true });
    writeFileSync(join(root, "server-function", "index.mjs"), "x");

    const out = resolveOpenNextOutput(cwd);
    assert.equal(out.serverDir, join(root, "server-function"));
  });

  it("detects cache, image, and revalidation dirs when present", () => {
    const root = join(cwd, ".open-next");
    makeAssets(root);
    mkdirSync(join(root, "server-functions", "default"), { recursive: true });
    writeFileSync(join(root, "server-functions", "default", "index.mjs"), "x");
    mkdirSync(join(root, "cache"), { recursive: true });
    mkdirSync(join(root, "image-optimization-function"), { recursive: true });
    writeFileSync(join(root, "image-optimization-function", "index.mjs"), "x");
    mkdirSync(join(root, "revalidation-function"), { recursive: true });
    writeFileSync(join(root, "revalidation-function", "index.mjs"), "x");

    const out = resolveOpenNextOutput(cwd);
    assert.equal(out.cacheDir, join(root, "cache"));
    assert.equal(out.imageDir, join(root, "image-optimization-function"));
    assert.equal(out.revalidationDir, join(root, "revalidation-function"));
  });
});
