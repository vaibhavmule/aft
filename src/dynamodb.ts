/**
 * aft — DynamoDB tag/revalidation table for OpenNext
 *
 * Partition key: tag (S), sort key: path (S)
 * GSI "revalidate": path (S) + revalidatedAt (N)
 */
import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceInUseException,
  waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";

export function createDynamoClient(region: string, credentials?: object) {
  return new DynamoDBClient({
    region,
    ...(credentials ? { credentials: credentials as never } : {}),
  });
}

export function cacheTableName(project: string, accountId: string) {
  const safe = project
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .slice(0, 40);
  return `aft-${safe}-revalidate-${accountId.slice(-8)}`.slice(0, 255);
}

export async function ensureRevalidationTable(
  db: DynamoDBClient,
  tableName: string,
): Promise<{ name: string; created: boolean }> {
  try {
    await db.send(new DescribeTableCommand({ TableName: tableName }));
    return { name: tableName, created: false };
  } catch {
    // create
  }

  try {
    await db.send(
      new CreateTableCommand({
        TableName: tableName,
        BillingMode: "PAY_PER_REQUEST",
        AttributeDefinitions: [
          { AttributeName: "tag", AttributeType: "S" },
          { AttributeName: "path", AttributeType: "S" },
          { AttributeName: "revalidatedAt", AttributeType: "N" },
        ],
        KeySchema: [
          { AttributeName: "tag", KeyType: "HASH" },
          { AttributeName: "path", KeyType: "RANGE" },
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: "revalidate",
            KeySchema: [
              { AttributeName: "path", KeyType: "HASH" },
              { AttributeName: "revalidatedAt", KeyType: "RANGE" },
            ],
            Projection: { ProjectionType: "ALL" },
          },
        ],
      }),
    );
  } catch (err) {
    if (!(err instanceof ResourceInUseException)) throw err;
    return { name: tableName, created: false };
  }

  await waitUntilTableExists(
    { client: db, maxWaitTime: 120 },
    { TableName: tableName },
  );
  return { name: tableName, created: true };
}
