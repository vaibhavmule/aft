import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { estimateStackCost, inventoryFromState } from "./cost.js";

describe("estimateStackCost", () => {
  it("returns positive static estimate with S3 and CloudFront lines", () => {
    const stack = estimateStackCost("static", 1024 * 1024);
    assert.equal(stack.mode, "static");
    assert.ok(stack.totalUsd > 0);
    assert.ok(stack.lines.some((l) => l.service === "S3"));
    assert.ok(stack.lines.some((l) => l.service === "CloudFront"));
    assert.ok(!stack.lines.some((l) => l.service === "Lambda"));
  });

  it("includes Lambda DynamoDB SQS for ssr", () => {
    const stack = estimateStackCost("ssr", 1024 * 1024);
    assert.equal(stack.mode, "ssr");
    assert.ok(stack.lines.some((l) => l.service === "Lambda"));
    assert.ok(stack.lines.some((l) => l.service === "DynamoDB"));
    assert.ok(stack.lines.some((l) => l.service === "SQS"));
  });
});

describe("inventoryFromState", () => {
  it("lists IAM role by real name when present", () => {
    const items = inventoryFromState({
      mode: "ssr",
      bucket: "b",
      distributionId: "E123",
      serverFunctionName: "fn-server",
      lambdaRoleName: "aft-demo-lambda",
    });
    const iam = items.find((i) => i.service === "IAM");
    assert.ok(iam);
    assert.equal(iam?.id, "aft-demo-lambda");
  });
});
