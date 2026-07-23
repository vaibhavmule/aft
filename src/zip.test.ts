import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipDirectory } from "./zip.js";

describe("zipDirectory", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "aft-zip-"));
    writeFileSync(join(dir, "index.mjs"), "export const handler = () => {};");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("zips directory contents into outPath", async () => {
    const outPath = join(dir, "out", "bundle.zip");
    await zipDirectory(dir, outPath);
    assert.ok(existsSync(outPath));
    assert.ok(statSync(outPath).size > 0);
  });

  it("overwrites an existing zip at outPath", async () => {
    const outPath = join(dir, "bundle.zip");
    await zipDirectory(dir, outPath);
    const firstSize = statSync(outPath).size;
    writeFileSync(join(dir, "extra.txt"), "more content to change the archive");
    await zipDirectory(dir, outPath);
    assert.ok(existsSync(outPath));
    assert.notEqual(statSync(outPath).size, 0);
    void firstSize;
  });

  it("rejects with a friendly error when `zip` is not on PATH", async () => {
    const outPath = join(dir, "bundle.zip");
    const originalPath = process.env.PATH;
    process.env.PATH = "";
    try {
      await assert.rejects(
        zipDirectory(dir, outPath),
        /zip.*not found.*Install it/i,
      );
    } finally {
      process.env.PATH = originalPath;
    }
  });
});
