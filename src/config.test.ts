import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadConfig,
  loadState,
  resolveDeployDir,
  saveConfig,
  saveState,
} from "./config.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function tempCwd() {
  const dir = mkdtempSync(join(tmpdir(), "aft-config-"));
  dirs.push(dir);
  return dir;
}

describe("config load/save", () => {
  it("returns null when files are missing", () => {
    const cwd = tempCwd();
    assert.equal(loadConfig(cwd), null);
    assert.equal(loadState(cwd), null);
  });

  it("round-trips aft.json and state with accountId", () => {
    const cwd = tempCwd();
    saveConfig(
      {
        name: "hello",
        dir: "dist",
        region: "us-east-1",
        spa: true,
      },
      cwd,
    );
    saveState(
      {
        bucket: "aft-hello",
        region: "us-east-1",
        accountId: "111",
        distributionId: "E1",
        mode: "static",
      },
      cwd,
    );

    const config = loadConfig(cwd);
    const state = loadState(cwd);
    assert.equal(config?.name, "hello");
    assert.equal(config?.dir, "dist");
    assert.equal(state?.accountId, "111");
    assert.equal(state?.distributionId, "E1");
  });
});

describe("resolveDeployDir", () => {
  it("prefers explicit override", () => {
    const cwd = tempCwd();
    assert.equal(resolveDeployDir(null, "out", cwd), "out");
  });

  it("uses aft.json dir when present on disk", () => {
    const cwd = tempCwd();
    mkdirSync(join(cwd, "build"), { recursive: true });
    writeFileSync(join(cwd, "build", "index.html"), "<h1>x</h1>");
    assert.equal(
      resolveDeployDir(
        { name: "a", dir: "build", region: "us-east-1" },
        undefined,
        cwd,
      ),
      "build",
    );
  });

  it("finds dist with index.html when no override", () => {
    const cwd = tempCwd();
    mkdirSync(join(cwd, "dist"), { recursive: true });
    writeFileSync(join(cwd, "dist", "index.html"), "<h1>x</h1>");
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({
        scripts: { build: "vite build" },
        devDependencies: { vite: "^5" },
      }),
    );
    assert.equal(resolveDeployDir(null, undefined, cwd), "dist");
  });
});
