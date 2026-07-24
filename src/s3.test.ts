import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { S3Client } from "@aws-sdk/client-s3";
import {
  bucketName,
  deleteBucket,
  emptyBucketPrefix,
  ensureBucket,
  isBucketNotFoundError,
  putBucketPolicyForOac,
} from "./s3.js";
import { mockAwsClient, MockNotFoundError } from "./test-utils/mock-aws.js";

describe("isBucketNotFoundError", () => {
  it("accepts HTTP 404 and known AWS missing-bucket codes", () => {
    assert.equal(
      isBucketNotFoundError({ $metadata: { httpStatusCode: 404 } }),
      true,
    );
    assert.equal(isBucketNotFoundError({ name: "NotFound" }), true);
    assert.equal(isBucketNotFoundError({ name: "NoSuchBucket" }), true);
    assert.equal(
      isBucketNotFoundError({ name: "ResourceNotFoundException" }),
      true,
    );
  });

  it("rejects permission, throttle, and message-only lookalikes", () => {
    assert.equal(
      isBucketNotFoundError({
        name: "AccessDenied",
        $metadata: { httpStatusCode: 403 },
        message: "bucket not found",
      }),
      false,
    );
    assert.equal(
      isBucketNotFoundError({
        name: "SlowDown",
        $metadata: { httpStatusCode: 503 },
      }),
      false,
    );
    assert.equal(
      isBucketNotFoundError(new Error("endpoint not found")),
      false,
    );
  });
});

describe("bucketName", () => {
  it("slugs project and stays within 63 chars", () => {
    const name = bucketName("Hello World!!", "123456789012");
    assert.match(name, /^aft-hello-world-/);
    assert.ok(name.length <= 63);
  });

  it("truncates very long project names", () => {
    const name = bucketName("a".repeat(80), "999999999999");
    assert.ok(name.length <= 63);
    assert.ok(name.startsWith("aft-"));
  });
});

describe("ensureBucket (mock)", () => {
  it("returns false when bucket already exists", async () => {
    const s3 = mockAwsClient({
      HeadBucketCommand: async () => ({}),
    }) as unknown as S3Client;
    assert.equal(await ensureBucket(s3, "aft-x", "us-east-1"), false);
  });

  it("creates bucket + public access block when missing", async () => {
    const calls: string[] = [];
    const s3 = mockAwsClient({
      HeadBucketCommand: async () => {
        throw new MockNotFoundError("NotFound");
      },
      CreateBucketCommand: async (cmd) => {
        calls.push("CreateBucket");
        const input = (cmd as { input?: Record<string, unknown> }).input ?? {};
        assert.equal(input.Bucket, "aft-new");
        assert.equal(input.CreateBucketConfiguration, undefined);
        return {};
      },
      PutPublicAccessBlockCommand: async () => {
        calls.push("PutPublicAccessBlock");
        return {};
      },
    }) as unknown as S3Client;

    assert.equal(await ensureBucket(s3, "aft-new", "us-east-1"), true);
    assert.deepEqual(calls, ["CreateBucket", "PutPublicAccessBlock"]);
  });

  it("sets LocationConstraint outside us-east-1", async () => {
    let constraint: unknown;
    const s3 = mockAwsClient({
      HeadBucketCommand: async () => {
        throw new MockNotFoundError("NotFound");
      },
      CreateBucketCommand: async (cmd) => {
        const input = (cmd as { input?: { CreateBucketConfiguration?: unknown } })
          .input;
        constraint = input?.CreateBucketConfiguration;
        return {};
      },
      PutPublicAccessBlockCommand: async () => ({}),
    }) as unknown as S3Client;

    await ensureBucket(s3, "aft-eu", "eu-west-1");
    assert.deepEqual(constraint, { LocationConstraint: "eu-west-1" });
  });

  it("rethrows AccessDenied instead of attempting CreateBucket", async () => {
    const s3 = mockAwsClient({
      HeadBucketCommand: async () => {
        const err = new Error("Access Denied") as Error & {
          name: string;
          $metadata: { httpStatusCode: number };
        };
        err.name = "AccessDenied";
        err.$metadata = { httpStatusCode: 403 };
        throw err;
      },
      CreateBucketCommand: async () => {
        assert.fail("CreateBucket must not run on AccessDenied");
      },
    }) as unknown as S3Client;

    await assert.rejects(() => ensureBucket(s3, "aft-denied", "us-east-1"), {
      name: "AccessDenied",
    });
  });
});

describe("putBucketPolicyForOac (mock)", () => {
  it("writes policy with distribution ARN condition", async () => {
    let policyJson = "";
    const s3 = mockAwsClient({
      PutBucketPolicyCommand: async (cmd) => {
        policyJson = String(
          (cmd as { input?: { Policy?: string } }).input?.Policy ?? "",
        );
        return {};
      },
    }) as unknown as S3Client;

    await putBucketPolicyForOac(
      s3,
      "aft-b",
      "arn:aws:cloudfront::111:distribution/E1",
    );
    const policy = JSON.parse(policyJson);
    assert.equal(
      policy.Statement[0].Condition.StringEquals["AWS:SourceArn"],
      "arn:aws:cloudfront::111:distribution/E1",
    );
    assert.match(policy.Statement[0].Resource, /aft-b\/\*/);
  });
});

describe("emptyBucketPrefix / deleteBucket (mock)", () => {
  it("deletes listed objects then stops", async () => {
    const deleted: string[] = [];
    let lists = 0;
    const s3 = mockAwsClient({
      ListObjectsV2Command: async () => {
        lists += 1;
        if (lists === 1) {
          return {
            Contents: [{ Key: "a.html" }, { Key: "b.js" }],
            IsTruncated: false,
          };
        }
        return { Contents: [], IsTruncated: false };
      },
      DeleteObjectsCommand: async (cmd) => {
        const objs =
          (cmd as { input?: { Delete?: { Objects?: { Key: string }[] } } })
            .input?.Delete?.Objects ?? [];
        deleted.push(...objs.map((o) => o.Key));
        return {};
      },
    }) as unknown as S3Client;

    await emptyBucketPrefix(s3, "aft-b");
    assert.deepEqual(deleted, ["a.html", "b.js"]);
  });

  it("empties then deletes bucket and policy", async () => {
    const calls: string[] = [];
    const s3 = mockAwsClient({
      ListObjectsV2Command: async () => ({ Contents: [], IsTruncated: false }),
      DeleteBucketPolicyCommand: async () => {
        calls.push("DeleteBucketPolicy");
        return {};
      },
      DeleteBucketCommand: async () => {
        calls.push("DeleteBucket");
        return {};
      },
    }) as unknown as S3Client;

    await deleteBucket(s3, "aft-gone");
    assert.deepEqual(calls, ["DeleteBucketPolicy", "DeleteBucket"]);
  });

  it("continues when bucket policy is already gone", async () => {
    const calls: string[] = [];
    const s3 = mockAwsClient({
      ListObjectsV2Command: async () => ({ Contents: [], IsTruncated: false }),
      DeleteBucketPolicyCommand: async () => {
        throw new Error("NoSuchBucketPolicy");
      },
      DeleteBucketCommand: async () => {
        calls.push("DeleteBucket");
        return {};
      },
    }) as unknown as S3Client;

    await deleteBucket(s3, "aft-gone");
    assert.deepEqual(calls, ["DeleteBucket"]);
  });
});
