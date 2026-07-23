import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SQSClient } from "@aws-sdk/client-sqs";
import { QueueNameExists } from "@aws-sdk/client-sqs";
import type { LambdaClient } from "@aws-sdk/client-lambda";
import {
  ensureQueueEventSource,
  ensureRevalidationQueue,
  revalidationQueueName,
} from "./sqs.js";
import { mockAwsClient } from "./test-utils/mock-aws.js";

describe("revalidationQueueName", () => {
  it("slugs project and ends with .fifo", () => {
    const name = revalidationQueueName("Hello World!");
    assert.ok(name.endsWith(".fifo"));
    assert.ok(name.startsWith("aft-hello-world"));
  });
});

describe("ensureRevalidationQueue (mock)", () => {
  it("returns existing queue URL + ARN without creating", async () => {
    let created = false;
    const sqs = mockAwsClient({
      GetQueueUrlCommand: async () => ({
        QueueUrl: "https://sqs.us-east-1.amazonaws.com/1/q.fifo",
      }),
      GetQueueAttributesCommand: async () => ({
        Attributes: { QueueArn: "arn:aws:sqs:us-east-1:1:q.fifo" },
      }),
      CreateQueueCommand: async () => {
        created = true;
        return {};
      },
    }) as unknown as SQSClient;

    const result = await ensureRevalidationQueue(sqs, "aft-x-revalidate.fifo");
    assert.equal(result.created, false);
    assert.equal(result.arn, "arn:aws:sqs:us-east-1:1:q.fifo");
    assert.equal(created, false);
  });

  it("creates the queue when missing", async () => {
    let createCalls = 0;
    const sqs = mockAwsClient({
      GetQueueUrlCommand: async () => {
        throw new Error("QueueDoesNotExist");
      },
      CreateQueueCommand: async () => {
        createCalls += 1;
        return { QueueUrl: "https://sqs.us-east-1.amazonaws.com/1/new.fifo" };
      },
      GetQueueAttributesCommand: async () => ({
        Attributes: { QueueArn: "arn:aws:sqs:us-east-1:1:new.fifo" },
      }),
    }) as unknown as SQSClient;

    const result = await ensureRevalidationQueue(sqs, "aft-new-revalidate.fifo");
    assert.equal(result.created, true);
    assert.equal(createCalls, 1);
    assert.equal(result.arn, "arn:aws:sqs:us-east-1:1:new.fifo");
  });

  it("falls back to the existing queue on a concurrent create (QueueNameExists)", async () => {
    let getUrlCalls = 0;
    const sqs = mockAwsClient({
      GetQueueUrlCommand: async () => {
        getUrlCalls += 1;
        if (getUrlCalls === 1) throw new Error("QueueDoesNotExist");
        return { QueueUrl: "https://sqs.us-east-1.amazonaws.com/1/race.fifo" };
      },
      CreateQueueCommand: async () => {
        throw new QueueNameExists({
          message: "Queue already exists",
          $metadata: {},
        });
      },
      GetQueueAttributesCommand: async () => ({
        Attributes: { QueueArn: "arn:aws:sqs:us-east-1:1:race.fifo" },
      }),
    }) as unknown as SQSClient;

    const result = await ensureRevalidationQueue(sqs, "aft-race-revalidate.fifo");
    assert.equal(result.created, false);
    assert.equal(result.arn, "arn:aws:sqs:us-east-1:1:race.fifo");
    assert.equal(getUrlCalls, 2);
  });
});

describe("ensureQueueEventSource (mock)", () => {
  it("does nothing when a mapping already exists", async () => {
    let createCalls = 0;
    const lambda = mockAwsClient({
      ListEventSourceMappingsCommand: async () => ({
        EventSourceMappings: [{ UUID: "existing" }],
      }),
      CreateEventSourceMappingCommand: async () => {
        createCalls += 1;
        return {};
      },
    }) as unknown as LambdaClient;

    await ensureQueueEventSource(lambda, {
      functionName: "fn",
      queueArn: "arn:aws:sqs:us-east-1:1:q.fifo",
    });
    assert.equal(createCalls, 0);
  });

  it("creates a mapping when missing", async () => {
    let created: Record<string, unknown> | undefined;
    const lambda = mockAwsClient({
      ListEventSourceMappingsCommand: async () => ({
        EventSourceMappings: [],
      }),
      CreateEventSourceMappingCommand: async (cmd) => {
        created = (cmd as { input?: Record<string, unknown> }).input;
        return {};
      },
    }) as unknown as LambdaClient;

    await ensureQueueEventSource(lambda, {
      functionName: "fn",
      queueArn: "arn:aws:sqs:us-east-1:1:q.fifo",
    });
    assert.equal(created?.FunctionName, "fn");
    assert.equal(created?.EventSourceArn, "arn:aws:sqs:us-east-1:1:q.fifo");
  });
});
