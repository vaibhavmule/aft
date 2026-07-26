import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runTeardown } from "./destroy-project.js";
import {
  createMockAws,
  MockNotFoundError,
} from "./test-utils/mock-aws.js";
import type { AftState } from "./config.js";

function s3OriginConfig(enabled = true) {
  return {
    ETag: "ETAG1",
    DistributionConfig: {
      Enabled: enabled,
      CallerReference: "test",
      Comment: "aft-test",
      Origins: {
        Quantity: 1,
        Items: [
          {
            Id: "s3-origin",
            DomainName: "aft-hello.s3.us-east-1.amazonaws.com",
            S3OriginConfig: { OriginAccessIdentity: "" },
          },
        ],
      },
      DefaultCacheBehavior: {
        TargetOriginId: "s3-origin",
        ViewerProtocolPolicy: "redirect-to-https",
        TrustedSigners: { Enabled: false, Quantity: 0 },
        ForwardedValues: {
          QueryString: false,
          Cookies: { Forward: "none" },
        },
        MinTTL: 0,
        FunctionAssociations: { Quantity: 0, Items: [] },
      },
    },
  };
}

function staticCfHandlers() {
  return {
    GetDistributionConfigCommand: async () => s3OriginConfig(true),
    UpdateDistributionCommand: async () => ({}),
    GetDistributionCommand: async () => ({
      Distribution: { Status: "Deployed", Id: "E123" },
    }),
    DeleteDistributionCommand: async () => ({}),
    DescribeFunctionCommand: async () => ({ ETag: "FN1" }),
    DeleteFunctionCommand: async () => ({}),
    ListOriginAccessControlsCommand: async () => ({
      OriginAccessControlList: {
        Items: [{ Name: "aft-hello-oac", Id: "OAC1" }],
      },
    }),
    GetOriginAccessControlCommand: async () => ({ ETag: "OACETAG" }),
    DeleteOriginAccessControlCommand: async () => ({}),
  };
}

function emptyS3Handlers() {
  return {
    ListObjectsV2Command: async () => ({ Contents: [], IsTruncated: false }),
    DeleteBucketPolicyCommand: async () => ({}),
    DeleteBucketCommand: async () => ({}),
  };
}

describe("runTeardown (mock AWS)", () => {
  it("deletes static CloudFront + S3 and records deleted keys", async () => {
    const progress: string[] = [];
    const deleted: string[] = [];
    const aws = createMockAws({
      cloudfront: staticCfHandlers(),
      s3: emptyS3Handlers(),
    });

    const state: AftState = {
      bucket: "aft-hello-123",
      region: "us-east-1",
      distributionId: "E123",
      mode: "static",
      oacId: "OAC1",
      oacName: "aft-hello-oac",
      cloudFrontFunctionNames: ["aft-hello-preview"],
    };

    await runTeardown({
      aws,
      state,
      project: "hello",
      mode: "static",
      progress: (m) => progress.push(m),
      deleted,
    });

    assert.ok(deleted.includes("cloudfront:E123"));
    assert.ok(deleted.includes("s3:aft-hello-123"));
    assert.ok(deleted.some((d) => d.startsWith("cf-function:")));
    assert.ok(progress.some((p) => /CloudFront/.test(p)));
    assert.ok(progress.some((p) => /bucket/.test(p)));
  });

  it("tears down SSR lambda + dynamodb when present", async () => {
    const deleted: string[] = [];
    const aws = createMockAws({
      cloudfront: {
        ListOriginAccessControlsCommand: async () => ({
          OriginAccessControlList: { Items: [] },
        }),
        DescribeFunctionCommand: async () => {
          throw new MockNotFoundError("NoSuchFunctionExists");
        },
      },
      s3: emptyS3Handlers(),
      lambda: {
        DeleteFunctionCommand: async () => ({}),
      },
      logs: {
        DeleteLogGroupCommand: async () => ({}),
      },
      dynamodb: {
        DeleteTableCommand: async () => ({}),
        DescribeTableCommand: async () => {
          throw new MockNotFoundError("ResourceNotFoundException");
        },
      },
      sqs: {
        DeleteQueueCommand: async () => ({}),
      },
      iam: {
        DeleteRolePolicyCommand: async () => ({}),
        DetachRolePolicyCommand: async () => ({}),
        DeleteRoleCommand: async () => ({}),
      },
    });

    const state: AftState = {
      bucket: "aft-ssr-1",
      region: "us-east-1",
      mode: "ssr",
      serverFunctionName: "aft-app-server",
      cacheTableName: "aft-app-table",
      revalidationQueueUrl:
        "https://sqs.us-east-1.amazonaws.com/111/aft-app-revalidate",
      lambdaRoleName: "aft-app-lambda",
    };

    await runTeardown({
      aws,
      state,
      project: "app",
      mode: "ssr",
      progress: () => {},
      deleted,
    });

    assert.ok(deleted.includes("lambda:aft-app-server"));
    assert.ok(deleted.includes("dynamodb:aft-app-table"));
    assert.ok(deleted.includes("s3:aft-ssr-1"));
    assert.ok(deleted.some((d) => d.startsWith("sqs:")));
    assert.ok(deleted.includes("iam:aft-app-lambda"));
  });

  it("treats missing CloudFront as already gone", async () => {
    const deleted: string[] = [];
    const progress: string[] = [];
    const aws = createMockAws({
      cloudfront: {
        GetDistributionConfigCommand: async () => {
          throw new MockNotFoundError("NoSuchDistribution");
        },
        ListOriginAccessControlsCommand: async () => ({
          OriginAccessControlList: { Items: [] },
        }),
        DescribeFunctionCommand: async () => {
          throw new MockNotFoundError("NoSuchFunctionExists");
        },
      },
      s3: emptyS3Handlers(),
    });

    await runTeardown({
      aws,
      state: {
        bucket: "aft-x",
        region: "us-east-1",
        distributionId: "EGONE",
        mode: "static",
      },
      project: "x",
      mode: "static",
      progress: (m) => progress.push(m),
      deleted,
    });

    assert.ok(progress.some((p) => /already gone/.test(p)));
    assert.ok(deleted.includes("s3:aft-x"));
    assert.ok(!deleted.includes("cloudfront:EGONE"));
  });
});
