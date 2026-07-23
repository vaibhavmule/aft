import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectProject } from "./detect.js";

describe("detectProject", () => {
  it("detects static HTML without package.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "aft-detect-"));
    try {
      writeFileSync(join(dir, "index.html"), "<h1>hi</h1>");
      const d = detectProject(dir);
      assert.equal(d.framework, "static");
      assert.equal(d.staticDeployable, true);
      assert.equal(d.outDir, ".");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("detects vite from package.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "aft-detect-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          scripts: { build: "vite build" },
          devDependencies: { vite: "^5.0.0" },
        }),
      );
      const d = detectProject(dir);
      assert.equal(d.framework, "vite");
      assert.equal(d.staticDeployable, true);
      assert.ok(d.buildScript);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("detects next-ssr when next is present without export", () => {
    const dir = mkdtempSync(join(tmpdir(), "aft-detect-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          scripts: { build: "next build" },
          dependencies: { next: "^15.0.0", react: "^19.0.0" },
        }),
      );
      writeFileSync(join(dir, "next.config.mjs"), "export default {};\n");
      const d = detectProject(dir);
      assert.equal(d.framework, "next-ssr");
      assert.equal(d.staticDeployable, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("detects next-static when output export is set", () => {
    const dir = mkdtempSync(join(tmpdir(), "aft-detect-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          scripts: { build: "next build" },
          dependencies: { next: "^15.0.0" },
        }),
      );
      writeFileSync(
        join(dir, "next.config.mjs"),
        "export default { output: 'export' };\n",
      );
      const d = detectProject(dir);
      assert.equal(d.framework, "next-static");
      assert.equal(d.staticDeployable, true);
      assert.equal(d.outDir, "out");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("detects vue without vite as vue", () => {
    const dir = mkdtempSync(join(tmpdir(), "aft-detect-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          scripts: { build: "vue-cli-service build" },
          dependencies: { vue: "^3.0.0" },
        }),
      );
      const d = detectProject(dir);
      assert.equal(d.framework, "vue");
      assert.equal(d.staticDeployable, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns unknown when nothing matches", () => {
    const dir = mkdtempSync(join(tmpdir(), "aft-detect-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "empty-lib" }),
      );
      const d = detectProject(dir);
      assert.equal(d.framework, "unknown");
      assert.equal(d.staticDeployable, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
