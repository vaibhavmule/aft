import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mockAwsClient, createMockAws, MockNotFoundError } from "./mock-aws.js";

describe("mock AWS helpers", () => {
  it("createMockAws exposes accountId and region", () => {
    const aws = createMockAws({ accountId: "42", region: "eu-west-1" });
    assert.equal(aws.accountId, "42");
    assert.equal(aws.region, "eu-west-1");
  });

  it("mockAwsClient routes by command name", async () => {
    const client = mockAwsClient({
      HeadBucketCommand: async () => ({ ok: true }),
    });
    const result = await client.send({
      constructor: { name: "HeadBucketCommand" },
      input: { Bucket: "x" },
    });
    assert.deepEqual(result, { ok: true });
  });

  it("defaults to not-found when no handler", async () => {
    const client = mockAwsClient({});
    await assert.rejects(
      () =>
        client.send({
          constructor: { name: "GetFunctionCommand" },
        }),
      MockNotFoundError,
    );
  });
});
