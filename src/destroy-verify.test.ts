import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkTargetsLive,
  formatLiveChecks,
  planDestroyTargets,
  remainingLive,
  waitTableGone,
  dynamoTableLiveStatus,
} from "./destroy-verify.js";
import {
  createMockAws,
  MockNotFoundError,
  sequenceHandlers,
} from "./test-utils/mock-aws.js";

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

  it("plans SSR lambda + dynamodb + sqs + iam + logs", () => {
    const targets = planDestroyTargets(
      {
        bucket: "aft-ssr-1",
        distributionId: "E999",
        mode: "ssr",
        region: "us-east-1",
        serverFunctionName: "aft-app-server",
        imageFunctionName: "aft-app-image",
        revalidationFunctionName: "aft-app-revalidate",
        cacheTableName: "aft-app-revalidate-123",
        revalidationQueueUrl:
          "https://sqs.us-east-1.amazonaws.com/111/aft-app-revalidate",
        lambdaRoleName: "aft-app-lambda",
      },
      "app",
    );
    const keys = targets.map((t) => t.key);
    assert.ok(keys.includes("lambda:aft-app-server"));
    assert.ok(keys.includes("logs:/aws/lambda/aft-app-server"));
    assert.ok(keys.includes("dynamodb:aft-app-revalidate-123"));
    assert.ok(
      keys.some((k) => k.startsWith("sqs:") && k.includes("aft-app-revalidate")),
    );
    assert.ok(keys.includes("iam:aft-app-lambda"));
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

  it("dynamo DELETING is not remaining", () => {
    const live = dynamoTableLiveStatus("DELETING");
    assert.equal(live.exists, false);
    assert.equal(live.note, "deleting");
  });

  it("formatLiveChecks marks PRESENT and gone", () => {
    const text = formatLiveChecks([
      {
        key: "s3:b",
        service: "S3",
        kind: "Bucket",
        id: "b",
        exists: true,
      },
      {
        key: "s3:c",
        service: "S3",
        kind: "Bucket",
        id: "c",
        exists: false,
        note: "not found",
      },
    ]);
    assert.match(text, /PRESENT/);
    assert.match(text, /gone/);
    assert.match(text, /not found/);
  });
});

describe("checkTargetsLive (mock AWS)", () => {
  it("reports present S3 + gone CloudFront", async () => {
    const aws = createMockAws({
      s3: {
        HeadBucketCommand: async () => ({}),
      },
      cloudfront: {
        ListOriginAccessControlsCommand: async () => ({
          OriginAccessControlList: { Items: [] },
        }),
        GetDistributionCommand: async () => {
          throw new MockNotFoundError("NoSuchDistribution");
        },
      },
    });

    const checks = await checkTargetsLive(aws, [
      {
        key: "s3:my-bucket",
        service: "S3",
        kind: "Bucket",
        id: "my-bucket",
      },
      {
        key: "cloudfront:E1",
        service: "CloudFront",
        kind: "Distribution",
        id: "E1",
      },
    ]);

    assert.equal(checks[0].exists, true);
    assert.equal(checks[1].exists, false);
    assert.equal(remainingLive(checks).length, 1);
  });

  it("re-probes PRESENT results when confirmPresentRetries is set (S3 eventual consistency)", async () => {
    let headCalls = 0;
    const aws = createMockAws({
      s3: {
        // Stale 200 right after DeleteBucket, then the truth.
        HeadBucketCommand: async () => {
          headCalls += 1;
          if (headCalls === 1) return {};
          throw new MockNotFoundError("NotFound");
        },
      },
      cloudfront: {
        ListOriginAccessControlsCommand: async () => ({
          OriginAccessControlList: { Items: [] },
        }),
      },
    });

    const checks = await checkTargetsLive(
      aws,
      [{ key: "s3:b", service: "S3", kind: "Bucket", id: "b" }],
      { confirmPresentRetries: 2, retryDelayMs: 1 },
    );

    assert.equal(headCalls, 2);
    assert.equal(checks[0].exists, false);
    assert.equal(remainingLive(checks).length, 0);
  });

  it("treats DynamoDB DELETING as absent", async () => {
    const aws = createMockAws({
      cloudfront: {
        ListOriginAccessControlsCommand: async () => ({
          OriginAccessControlList: { Items: [] },
        }),
      },
      dynamodb: {
        DescribeTableCommand: async () => ({
          Table: { TableStatus: "DELETING" },
        }),
      },
    });

    const checks = await checkTargetsLive(aws, [
      {
        key: "dynamodb:t1",
        service: "DynamoDB",
        kind: "Table",
        id: "t1",
      },
    ]);

    assert.equal(checks[0].exists, false);
    assert.equal(checks[0].note, "deleting");
  });

  it("treats AccessDenied as uncertain present", async () => {
    const aws = createMockAws({
      cloudfront: {
        ListOriginAccessControlsCommand: async () => ({
          OriginAccessControlList: { Items: [] },
        }),
      },
      s3: {
        HeadBucketCommand: async () => {
          throw new Error("AccessDenied: not authorized");
        },
      },
    });

    const checks = await checkTargetsLive(aws, [
      {
        key: "s3:secret",
        service: "S3",
        kind: "Bucket",
        id: "secret",
      },
    ]);

    assert.equal(checks[0].exists, true);
    assert.match(checks[0].note ?? "", /probe uncertain/);
  });

  it("resolves OACs from list cache", async () => {
    const aws = createMockAws({
      cloudfront: {
        ListOriginAccessControlsCommand: async () => ({
          OriginAccessControlList: {
            Items: [{ Name: "aft-hello-oac", Id: "EABC" }],
          },
        }),
      },
    });

    const checks = await checkTargetsLive(aws, [
      {
        key: "oac:aft-hello-oac",
        service: "CloudFront",
        kind: "OAC",
        id: "aft-hello-oac",
      },
      {
        key: "oac:missing-oac",
        service: "CloudFront",
        kind: "OAC",
        id: "missing-oac",
      },
    ]);

    assert.equal(checks[0].exists, true);
    assert.equal(checks[1].exists, false);
  });

  it("probes Lambda SQS IAM and log groups", async () => {
    const queueUrl =
      "https://sqs.us-east-1.amazonaws.com/111/aft-app-revalidate";
    const aws = createMockAws({
      cloudfront: {
        ListOriginAccessControlsCommand: async () => ({
          OriginAccessControlList: { Items: [] },
        }),
      },
      lambda: {
        GetFunctionCommand: async () => ({ Configuration: {} }),
      },
      sqs: {
        GetQueueAttributesCommand: async () => ({
          Attributes: { QueueArn: "arn:aws:sqs:us-east-1:111:q" },
        }),
      },
      iam: {
        GetRoleCommand: async () => ({ Role: { RoleName: "aft-app-lambda" } }),
      },
      logs: {
        DescribeLogGroupsCommand: async () => ({
          logGroups: [{ logGroupName: "/aws/lambda/aft-app-server" }],
        }),
      },
    });

    const checks = await checkTargetsLive(aws, [
      {
        key: "lambda:aft-app-server",
        service: "Lambda",
        kind: "Function",
        id: "aft-app-server",
      },
      {
        key: `sqs:${queueUrl}`,
        service: "SQS",
        kind: "Queue",
        id: "aft-app-revalidate",
      },
      {
        key: "iam:aft-app-lambda",
        service: "IAM",
        kind: "Role",
        id: "aft-app-lambda",
      },
      {
        key: "logs:/aws/lambda/aft-app-server",
        service: "CloudWatch",
        kind: "Log group",
        id: "/aws/lambda/aft-app-server",
      },
    ]);

    assert.equal(checks.every((c) => c.exists), true);
  });

  it("marks missing Lambda and logs as gone", async () => {
    const aws = createMockAws({
      cloudfront: {
        ListOriginAccessControlsCommand: async () => ({
          OriginAccessControlList: { Items: [] },
        }),
      },
      lambda: {
        GetFunctionCommand: async () => {
          throw new MockNotFoundError("ResourceNotFoundException");
        },
      },
      logs: {
        DescribeLogGroupsCommand: async () => ({ logGroups: [] }),
      },
    });

    const checks = await checkTargetsLive(aws, [
      {
        key: "lambda:gone",
        service: "Lambda",
        kind: "Function",
        id: "gone",
      },
      {
        key: "logs:/aws/lambda/gone",
        service: "CloudWatch",
        kind: "Log group",
        id: "/aws/lambda/gone",
      },
    ]);

    assert.equal(checks[0].exists, false);
    assert.equal(checks[1].exists, false);
  });
});

describe("waitTableGone (mock DynamoDB)", () => {
  it("returns when table is not found", async () => {
    const aws = createMockAws({
      dynamodb: {
        DescribeTableCommand: async () => {
          throw new MockNotFoundError("ResourceNotFoundException");
        },
      },
    });

    await waitTableGone(aws.dynamodb, "gone-table", {
      timeoutMs: 500,
      intervalMs: 1,
    });
  });

  it("polls DELETING then gone", async () => {
    const waits: string[] = [];
    const aws = createMockAws({
      dynamodb: {
        DescribeTableCommand: sequenceHandlers(
          async () => ({ Table: { TableStatus: "DELETING" } }),
          async () => {
            throw new MockNotFoundError("ResourceNotFoundException");
          },
        ),
      },
    });

    await waitTableGone(aws.dynamodb, "t-deleting", {
      timeoutMs: 2_000,
      intervalMs: 1,
      onWait: (msg) => waits.push(msg),
    });

    assert.ok(waits.some((m) => /DELETING/.test(m)));
  });

  it("times out if table never disappears", async () => {
    const aws = createMockAws({
      dynamodb: {
        DescribeTableCommand: async () => ({
          Table: { TableStatus: "DELETING" },
        }),
      },
    });

    await assert.rejects(
      () =>
        waitTableGone(aws.dynamodb, "stuck", {
          timeoutMs: 30,
          intervalMs: 5,
        }),
      /Timed out/,
    );
  });
});
