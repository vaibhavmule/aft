import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { planDestroyTargets, remainingLive } from "./destroy-verify.js";

describe("destroy-verify plan", () => {
  it("plans s3 + cloudfront + oac + functions for static", () => {
    const targets = planDestroyTargets(
      {
        bucket: "aft-hello-123",
        distributionId: "E123",
        mode: "static",
        region: "us-east-1",
      },
      "hello",
    );
    const keys = targets.map((t) => t.key);
    assert.ok(keys.includes("s3:aft-hello-123"));
    assert.ok(keys.includes("cloudfront:E123"));
    assert.ok(keys.some((k) => k.startsWith("oac:")));
    assert.ok(keys.some((k) => k.startsWith("cf-fn:")));
  });

  it("remainingLive filters present only", () => {
    const rem = remainingLive([
      {
        key: "a",
        service: "S3",
        kind: "Bucket",
        id: "x",
        exists: true,
      },
      {
        key: "b",
        service: "S3",
        kind: "Bucket",
        id: "y",
        exists: false,
      },
    ]);
    assert.equal(rem.length, 1);
    assert.equal(rem[0].id, "x");
  });
});
