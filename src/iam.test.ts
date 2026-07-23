import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { IAMClient } from "@aws-sdk/client-iam";
import { ensureLambdaRole } from "./iam.js";
import { mockAwsClient } from "./test-utils/mock-aws.js";

describe("ensureLambdaRole (mock)", () => {
  it("creates the role + attaches basic execution policy when missing", async () => {
    let attached: string | undefined;
    let created = false;
    const iam = mockAwsClient({
      GetRoleCommand: async () => {
        throw new Error("NoSuchEntity");
      },
      CreateRoleCommand: async () => {
        created = true;
        return { Role: { Arn: "arn:aws:iam::1:role/aft-demo" } };
      },
      AttachRolePolicyCommand: async (cmd) => {
        attached = (cmd as { input?: { PolicyArn?: string } }).input?.PolicyArn;
        return {};
      },
      PutRolePolicyCommand: async () => ({}),
    }) as unknown as IAMClient;

    const arn = await ensureLambdaRole(iam, {
      roleName: "aft-demo",
      bucket: "aft-demo-1",
      tableName: "aft-demo-revalidate-1234",
      queueArn: "arn:aws:sqs:us-east-1:1:aft-demo-revalidate.fifo",
      region: "us-east-1",
      accountId: "111122223333",
    });

    assert.equal(arn, "arn:aws:iam::1:role/aft-demo");
    assert.ok(created);
    assert.match(attached ?? "", /AWSLambdaBasicExecutionRole/);
  });

  it("reuses an existing role without recreating it", async () => {
    let createCalls = 0;
    const iam = mockAwsClient({
      GetRoleCommand: async () => ({
        Role: { Arn: "arn:aws:iam::1:role/aft-demo" },
      }),
      CreateRoleCommand: async () => {
        createCalls += 1;
        return { Role: { Arn: "arn:aws:iam::1:role/aft-demo" } };
      },
      PutRolePolicyCommand: async () => ({}),
    }) as unknown as IAMClient;

    const arn = await ensureLambdaRole(iam, {
      roleName: "aft-demo",
      bucket: "aft-demo-1",
      tableName: "aft-demo-revalidate-1234",
      queueArn: "arn:aws:sqs:us-east-1:1:aft-demo-revalidate.fifo",
      region: "us-east-1",
      accountId: "111122223333",
    });

    assert.equal(arn, "arn:aws:iam::1:role/aft-demo");
    assert.equal(createCalls, 0);
  });

  it("scopes S3 writes/deletes to the cache namespace, reads bucket-wide", async () => {
    let policyDoc: { Statement: { Sid: string; Action: string[]; Resource: string | string[] }[] } | undefined;
    const iam = mockAwsClient({
      GetRoleCommand: async () => ({
        Role: { Arn: "arn:aws:iam::1:role/aft-demo" },
      }),
      PutRolePolicyCommand: async (cmd) => {
        const doc = (cmd as { input?: { PolicyDocument?: string } }).input
          ?.PolicyDocument;
        policyDoc = doc ? JSON.parse(doc) : undefined;
        return {};
      },
    }) as unknown as IAMClient;

    await ensureLambdaRole(iam, {
      roleName: "aft-demo",
      bucket: "aft-demo-1",
      tableName: "aft-demo-revalidate-1234",
      queueArn: "arn:aws:sqs:us-east-1:1:aft-demo-revalidate.fifo",
      region: "us-east-1",
      accountId: "111122223333",
    });

    const read = policyDoc?.Statement.find((s) => s.Sid === "OpenNextS3Read");
    const write = policyDoc?.Statement.find((s) => s.Sid === "OpenNextS3CacheWrite");
    assert.deepEqual(read?.Resource, ["arn:aws:s3:::aft-demo-1/*"]);
    assert.deepEqual(write?.Resource, [
      "arn:aws:s3:::aft-demo-1/_cache/*",
      "arn:aws:s3:::aft-demo-1/_aft/*",
    ]);
    assert.ok(!write?.Action.includes("s3:GetObject"));
    assert.ok(read?.Action.includes("s3:GetObject"));
  });
});
