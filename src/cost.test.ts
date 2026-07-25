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

  it("lists CloudWatch log groups for SSR functions", () => {
    const items = inventoryFromState({
      mode: "ssr",
      serverFunctionName: "aft-app-server",
      imageFunctionName: "aft-app-image",
    });
    const logs = items.filter((i) => i.service === "CloudWatch");
    assert.equal(logs.length, 2);
    assert.ok(logs.some((l) => l.id === "/aws/lambda/aft-app-server"));
    assert.ok(logs.some((l) => l.id === "/aws/lambda/aft-app-image"));
  });

  it("static guesses omit Lambda OAC and xfh function", () => {
    const items = inventoryFromState(
      {
        mode: "static",
        bucket: "aft-hello-123",
        distributionId: "E1",
        domainName: "d111.cloudfront.net",
        region: "us-east-1",
      },
      { project: "aft-hello" },
    );
    const oacs = items.filter((i) => i.kind === "OAC").map((i) => i.id);
    const fns = items.filter((i) => i.kind === "Function").map((i) => i.id);
    assert.ok(oacs.includes("aft-aft-hello"));
    assert.ok(!oacs.some((id) => id.includes("lambda")));
    assert.ok(fns.some((n) => n.includes("preview")));
    assert.ok(fns.some((n) => n.includes("env")));
    assert.ok(!fns.some((n) => n.includes("xfh")));
  });
});
