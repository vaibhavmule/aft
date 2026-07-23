import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { ResourceInUseException } from "@aws-sdk/client-dynamodb";
import { cacheTableName, ensureRevalidationTable } from "./dynamodb.js";
import { mockAwsClient, sequenceHandlers } from "./test-utils/mock-aws.js";

describe("cacheTableName", () => {
  it("slugs project and suffixes with account id", () => {
    const name = cacheTableName("Hello World!", "111122223333");
    assert.equal(name, "aft-hello-world--revalidate-22223333");
    assert.ok(name.endsWith("22223333"));
  });
});

describe("ensureRevalidationTable (mock)", () => {
  it("returns existing table without creating", async () => {
    let created = false;
    const db = mockAwsClient({
      DescribeTableCommand: async () => ({ Table: { TableStatus: "ACTIVE" } }),
      CreateTableCommand: async () => {
        created = true;
        return {};
      },
    }) as unknown as DynamoDBClient;

    const result = await ensureRevalidationTable(db, "aft-x-revalidate-1234");
    assert.equal(result.created, false);
    assert.equal(created, false);
  });

  it("creates the table and waits for ACTIVE when missing", async () => {
    let createCalls = 0;
    const db = mockAwsClient({
      DescribeTableCommand: sequenceHandlers(
        async () => {
          throw new Error("ResourceNotFoundException");
        },
        async () => ({ Table: { TableStatus: "ACTIVE" } }),
      ),
      CreateTableCommand: async () => {
        createCalls += 1;
        return {};
      },
    }) as unknown as DynamoDBClient;

    const result = await ensureRevalidationTable(db, "aft-new-revalidate-1234");
    assert.equal(result.created, true);
    assert.equal(createCalls, 1);
  });

  it("treats a concurrent create (ResourceInUseException) as success", async () => {
    const db = mockAwsClient({
      DescribeTableCommand: async () => {
        throw new Error("ResourceNotFoundException");
      },
      CreateTableCommand: async () => {
        throw new ResourceInUseException({
          message: "Table already being created",
          $metadata: {},
        });
      },
    }) as unknown as DynamoDBClient;

    const result = await ensureRevalidationTable(db, "aft-race-revalidate-1234");
    assert.equal(result.created, false);
    assert.equal(result.name, "aft-race-revalidate-1234");
  });
});
