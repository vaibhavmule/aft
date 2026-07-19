import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDeployEnv, parseEnvFile } from "./env.js";

describe("parseEnvFile", () => {
  it("parses keys, comments, and quotes", () => {
    const parsed = parseEnvFile(
      [
        "# comment",
        "A=1",
        "B=from-env",
        "C='quoted'",
        'D="double"',
        "BAD",
        "1INVALID=x",
      ].join("\n"),
    );
    assert.equal(parsed.A, "1");
    assert.equal(parsed.B, "from-env");
    assert.equal(parsed.C, "quoted");
    assert.equal(parsed.D, "double");
    assert.equal(parsed["1INVALID"], undefined);
  });
});

describe("loadDeployEnv", () => {
  it("merges .env < .env.local < aft.json.env", () => {
    const dir = mkdtempSync(join(tmpdir(), "aft-env-"));
    try {
      writeFileSync(join(dir, ".env"), "A=1\nB=from-env\n");
      writeFileSync(join(dir, ".env.local"), "B=from-local\nC=secret\n");
      const env = loadDeployEnv(dir, {
        name: "t",
        dir: ".",
        region: "us-east-1",
        env: { D: "aft" },
      });
      assert.equal(env.vars.A, "1");
      assert.equal(env.vars.B, "from-local");
      assert.equal(env.vars.C, "secret");
      assert.equal(env.vars.D, "aft");
      assert.equal(env.count, 4);
      assert.ok(env.sources.includes(".env"));
      assert.ok(env.sources.includes(".env.local"));
      assert.ok(env.sources.includes("aft.json"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
