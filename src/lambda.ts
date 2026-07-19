/**
 * aft — Lambda + Function URL helpers for OpenNext server / image / revalidation
 *
 * Function URLs use AuthType AWS_IAM. Only CloudFront (via OAC + resource
 * policy) can invoke them — never Principal "*".
 */
import {
  CreateFunctionCommand,
  UpdateFunctionCodeCommand,
  UpdateFunctionConfigurationCommand,
  GetFunctionCommand,
  CreateFunctionUrlConfigCommand,
  GetFunctionUrlConfigCommand,
  UpdateFunctionUrlConfigCommand,
  AddPermissionCommand,
  RemovePermissionCommand,
  LambdaClient,
  waitUntilFunctionUpdated,
  Architecture,
  Runtime,
  PackageType,
} from "@aws-sdk/client-lambda";
import { type S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { createReadStream } from "node:fs";
import { zipDirectory } from "./zip.js";

async function uploadZipToS3(
  s3: S3Client,
  bucket: string,
  key: string,
  zipPath: string,
) {
  const upload = new Upload({
    client: s3,
    params: {
      Bucket: bucket,
      Key: key,
      Body: createReadStream(zipPath),
      ContentType: "application/zip",
    },
  });
  await upload.done();
}

async function functionExists(lambda: LambdaClient, name: string) {
  try {
    await lambda.send(new GetFunctionCommand({ FunctionName: name }));
    return true;
  } catch {
    return false;
  }
}

/** Zip a build folder, upload to S3, create or update the Lambda function. */
export async function ensureFunctionFromDir(
  lambda: LambdaClient,
  s3: S3Client,
  opts: {
    name: string;
    sourceDir: string;
    roleArn: string;
    bucket: string;
    s3Key: string;
    zipPath: string;
    memorySize: number;
    timeout: number;
    architectures?: Architecture[];
    environment: Record<string, string>;
    description: string;
  },
): Promise<{ name: string; arn: string; created: boolean }> {
  await zipDirectory(opts.sourceDir, opts.zipPath);
  await uploadZipToS3(s3, opts.bucket, opts.s3Key, opts.zipPath);

  const exists = await functionExists(lambda, opts.name);
  if (!exists) {
    const created = await lambda.send(
      new CreateFunctionCommand({
        FunctionName: opts.name,
        Role: opts.roleArn,
        Runtime: Runtime.nodejs20x,
        Handler: "index.handler",
        Code: { S3Bucket: opts.bucket, S3Key: opts.s3Key },
        Timeout: opts.timeout,
        MemorySize: opts.memorySize,
        Architectures: opts.architectures ?? [Architecture.x86_64],
        PackageType: PackageType.Zip,
        Description: opts.description,
        Environment: { Variables: opts.environment },
      }),
    );
    const arn = created.FunctionArn;
    if (!arn) throw new Error(`Failed to create Lambda ${opts.name}`);
    await waitUntilFunctionUpdated(
      { client: lambda, maxWaitTime: 120 },
      { FunctionName: opts.name },
    );
    return { name: opts.name, arn, created: true };
  }

  await lambda.send(
    new UpdateFunctionCodeCommand({
      FunctionName: opts.name,
      S3Bucket: opts.bucket,
      S3Key: opts.s3Key,
    }),
  );
  await waitUntilFunctionUpdated(
    { client: lambda, maxWaitTime: 120 },
    { FunctionName: opts.name },
  );

  await lambda.send(
    new UpdateFunctionConfigurationCommand({
      FunctionName: opts.name,
      Role: opts.roleArn,
      Timeout: opts.timeout,
      MemorySize: opts.memorySize,
      Environment: { Variables: opts.environment },
      Description: opts.description,
    }),
  );
  await waitUntilFunctionUpdated(
    { client: lambda, maxWaitTime: 120 },
    { FunctionName: opts.name },
  );

  const got = await lambda.send(
    new GetFunctionCommand({ FunctionName: opts.name }),
  );
  const arn = got.Configuration?.FunctionArn;
  if (!arn) throw new Error(`Failed to resolve Lambda ARN for ${opts.name}`);
  return { name: opts.name, arn, created: false };
}

async function removePermissionQuiet(
  lambda: LambdaClient,
  functionName: string,
  statementId: string,
) {
  try {
    await lambda.send(
      new RemovePermissionCommand({
        FunctionName: functionName,
        StatementId: statementId,
      }),
    );
  } catch {
    // already gone
  }
}

/**
 * Ensure Function URL exists with AuthType AWS_IAM (not public).
 * Call grantCloudFrontFunctionUrlAccess after the distribution ARN is known.
 */
export async function ensureFunctionUrl(
  lambda: LambdaClient,
  functionName: string,
): Promise<string> {
  try {
    const got = await lambda.send(
      new GetFunctionUrlConfigCommand({ FunctionName: functionName }),
    );
    if (got.AuthType !== "AWS_IAM") {
      await lambda.send(
        new UpdateFunctionUrlConfigCommand({
          FunctionName: functionName,
          AuthType: "AWS_IAM",
        }),
      );
    }
    await removePermissionQuiet(
      lambda,
      functionName,
      "FunctionURLAllowPublicAccess",
    );
    if (got.FunctionUrl) return got.FunctionUrl.replace(/\/$/, "");
  } catch {
    // create below
  }

  const created = await lambda.send(
    new CreateFunctionUrlConfigCommand({
      FunctionName: functionName,
      AuthType: "AWS_IAM",
      InvokeMode: "BUFFERED",
    }),
  );

  const url = created.FunctionUrl?.replace(/\/$/, "");
  if (!url) throw new Error(`Failed to create Function URL for ${functionName}`);
  return url;
}

/**
 * Allow only this CloudFront distribution to invoke the Function URL (OAC).
 * Grants both InvokeFunctionUrl and InvokeFunction (dual-auth requirement).
 */
export async function grantCloudFrontFunctionUrlAccess(
  lambda: LambdaClient,
  functionName: string,
  distributionArn: string,
) {
  const statements: Array<{
    id: string;
    action: "lambda:InvokeFunctionUrl" | "lambda:InvokeFunction";
  }> = [
    {
      id: "AllowCloudFrontInvokeFunctionUrl",
      action: "lambda:InvokeFunctionUrl",
    },
    {
      id: "AllowCloudFrontInvokeFunction",
      action: "lambda:InvokeFunction",
    },
  ];

  for (const s of statements) {
    await removePermissionQuiet(lambda, functionName, s.id);
    try {
      await lambda.send(
        new AddPermissionCommand({
          FunctionName: functionName,
          StatementId: s.id,
          Action: s.action,
          Principal: "cloudfront.amazonaws.com",
          SourceArn: distributionArn,
          ...(s.action === "lambda:InvokeFunctionUrl"
            ? { FunctionUrlAuthType: "AWS_IAM" as const }
            : {}),
        }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/ResourceConflictException|already exists/i.test(msg)) throw err;
    }
  }

  await removePermissionQuiet(
    lambda,
    functionName,
    "FunctionURLAllowPublicAccess",
  );
}

export function functionUrlHostname(functionUrl: string) {
  return new URL(functionUrl).hostname;
}

export function safeFunctionName(project: string, suffix: string) {
  const base = `aft-${project}-${suffix}`
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 64);
  return base.replace(/-$/, "") || `aft-fn-${suffix}`.slice(0, 64);
}
