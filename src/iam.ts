/**
 * aft — IAM roles for Next.js SSR Lambdas
 */
import {
  CreateRoleCommand,
  GetRoleCommand,
  AttachRolePolicyCommand,
  PutRolePolicyCommand,
  IAMClient,
} from "@aws-sdk/client-iam";

const LAMBDA_TRUST = JSON.stringify({
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Principal: { Service: "lambda.amazonaws.com" },
      Action: "sts:AssumeRole",
    },
  ],
});

export function createIamClient(region: string, credentials?: object) {
  return new IAMClient({
    region,
    ...(credentials ? { credentials: credentials as never } : {}),
  });
}

/** Idempotent Lambda execution role with scoped S3 / DynamoDB / SQS for OpenNext. */
export async function ensureLambdaRole(
  iam: IAMClient,
  opts: {
    roleName: string;
    bucket: string;
    tableName: string;
    queueArn: string;
    region: string;
    accountId: string;
  },
): Promise<string> {
  let roleArn: string | undefined;

  try {
    const got = await iam.send(new GetRoleCommand({ RoleName: opts.roleName }));
    roleArn = got.Role?.Arn;
  } catch {
    const created = await iam.send(
      new CreateRoleCommand({
        RoleName: opts.roleName,
        AssumeRolePolicyDocument: LAMBDA_TRUST,
        Description: "aft OpenNext Lambda execution role",
      }),
    );
    roleArn = created.Role?.Arn;
    await iam.send(
      new AttachRolePolicyCommand({
        RoleName: opts.roleName,
        PolicyArn:
          "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole",
      }),
    );
    await sleep(8_000);
  }

  if (!roleArn) throw new Error(`Failed to resolve IAM role ${opts.roleName}`);

  const tableArn = `arn:aws:dynamodb:${opts.region}:${opts.accountId}:table/${opts.tableName}`;
  const inline = {
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "OpenNextS3List",
        Effect: "Allow",
        Action: ["s3:ListBucket"],
        Resource: [`arn:aws:s3:::${opts.bucket}`],
      },
      {
        // Read is bucket-wide: OpenNext's image optimizer + server function
        // fetch any static asset by path.
        Sid: "OpenNextS3Read",
        Effect: "Allow",
        Action: ["s3:GetObject"],
        Resource: [`arn:aws:s3:::${opts.bucket}/*`],
      },
      {
        // Writes/deletes are scoped to the ISR cache namespace only — the
        // server function must never be able to overwrite or delete the
        // site's own static assets or another deploy's immutable prefix.
        Sid: "OpenNextS3CacheWrite",
        Effect: "Allow",
        Action: ["s3:PutObject", "s3:DeleteObject"],
        Resource: [
          `arn:aws:s3:::${opts.bucket}/_cache/*`,
          `arn:aws:s3:::${opts.bucket}/_aft/*`,
        ],
      },
      {
        Sid: "OpenNextDynamo",
        Effect: "Allow",
        Action: [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:DeleteItem",
          "dynamodb:Query",
          "dynamodb:BatchWriteItem",
          "dynamodb:UpdateItem",
        ],
        Resource: [tableArn, `${tableArn}/index/*`],
      },
      {
        Sid: "OpenNextSqs",
        Effect: "Allow",
        Action: [
          "sqs:SendMessage",
          "sqs:ReceiveMessage",
          "sqs:DeleteMessage",
          "sqs:GetQueueAttributes",
        ],
        Resource: opts.queueArn,
      },
    ],
  };

  await iam.send(
    new PutRolePolicyCommand({
      RoleName: opts.roleName,
      PolicyName: "aft-opennext",
      PolicyDocument: JSON.stringify(inline),
    }),
  );

  return roleArn;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
