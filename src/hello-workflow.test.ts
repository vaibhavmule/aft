import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detectProject } from "./detect.js";
import { formatAwsResourcePlan } from "./aws-plan.js";
import { loadConfig, saveConfig } from "./config.js";

/**
 * First-deploy "Hello World" path without AWS:
 * static HTML folder → detect → aft.json → resource plan (dry-run copy).
 */
describe("Hello World workflow (no AWS)", () => {
  it("detects static HTML and plans S3 + CloudFront ownership", () => {
    const dir = join(
      tmpdir(),
      `aft-hello-wf-${process.pid}-${Date.now()}`,
    );
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(
        join(dir, "index.html"),
        "<!doctype html><title>aft hello</title><h1>aft</h1>\n",
      );

      const detected = detectProject(dir);
      assert.equal(detected.framework, "static");
      assert.equal(detected.staticDeployable, true);
      assert.match(detected.label, /static/i);

      saveConfig(
        {
          name: "aft-hello",
          dir: ".",
          region: "us-east-1",
          spa: false,
        },
        dir,
      );
      const cfg = loadConfig(dir);
      assert.equal(cfg?.name, "aft-hello");
      assert.equal(cfg?.region, "us-east-1");

      const plan = formatAwsResourcePlan("static");
      assert.match(plan, /S3 bucket/);
      assert.match(plan, /CloudFront/);
      assert.match(plan, /You own these/);
      assert.doesNotMatch(plan, /DynamoDB/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
