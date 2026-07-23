import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LambdaClient } from "@aws-sdk/client-lambda";
import type { S3Client } from "@aws-sdk/client-s3";
import {
  ensureFunctionFromDir,
  ensureFunctionUrl,
  functionUrlHostname,
  grantCloudFrontFunctionUrlAccess,
  safeFunctionName,
} from "./lambda.js";
import { mockAwsClient } from "./test-utils/mock-aws.js";

/** Minimal stand-in for the S3Client.config the Upload (lib-storage) code path reads. */
function mockUploadableS3(handlers: Record<string, (cmd: unknown) => unknown>) {
  const client = mockAwsClient(handlers) as Record<string, unknown>;
  client.config = {
    endpoint: async () => ({ protocol: "https:", hostname: "s3.amazonaws.com" }),
  };
  return client as unknown as S3Client;
}

describe("safeFunctionName", () => {
  it("slugs and caps at 64 chars", () => {
    const name = safeFunctionName("Hello World!", "server");
    assert.match(name, /^aft-hello-world-server$/);
    assert.ok(name.length <= 64);
  });

  it("truncates long names", () => {
    const name = safeFunctionName("a".repeat(80), "revalidate");
    assert.ok(name.length <= 64);
    assert.ok(!name.endsWith("-"));
  });
});

describe("functionUrlHostname", () => {
  it("extracts hostname from function URL", () => {
    assert.equal(
      functionUrlHostname("https://abc.lambda-url.us-east-1.on.aws/"),
      "abc.lambda-url.us-east-1.on.aws",
    );
  });
});

describe("ensureFunctionFromDir (mock)", () => {
  let sourceDir: string;
  let buildDir: string;

  beforeEach(() => {
    sourceDir = mkdtempSync(join(tmpdir(), "aft-lambda-src-"));
    writeFileSync(join(sourceDir, "index.mjs"), "export const handler = () => {};");
    buildDir = mkdtempSync(join(tmpdir(), "aft-lambda-build-"));
  });

  afterEach(() => {
    rmSync(sourceDir, { recursive: true, force: true });
    rmSync(buildDir, { recursive: true, force: true });
  });

  it("creates the function when it doesn't exist yet", async () => {
    let createParams: Record<string, unknown> | undefined;
    const lambda = mockAwsClient({
      GetFunctionCommand: async () => {
        throw new Error("ResourceNotFoundException");
      },
      CreateFunctionCommand: async (cmd) => {
        createParams = (cmd as { input?: Record<string, unknown> }).input;
        return { FunctionArn: "arn:aws:lambda:us-east-1:1:function:server" };
      },
      GetFunctionConfigurationCommand: async () => ({
        LastUpdateStatus: "Successful",
      }),
    }) as unknown as LambdaClient;
    const s3 = mockUploadableS3({ PutObjectCommand: async () => ({}) });

    const result = await ensureFunctionFromDir(lambda, s3, {
      name: "aft-demo-server",
      sourceDir,
      roleArn: "arn:aws:iam::1:role/aft-demo",
      bucket: "aft-demo-1",
      s3Key: "_aft/server.zip",
      zipPath: join(buildDir, "server.zip"),
      memorySize: 512,
      timeout: 10,
      environment: { NODE_ENV: "production" },
      description: "aft server",
    });

    assert.equal(result.created, true);
    assert.equal(result.arn, "arn:aws:lambda:us-east-1:1:function:server");
    assert.equal(createParams?.FunctionName, "aft-demo-server");
    assert.equal(createParams?.Role, "arn:aws:iam::1:role/aft-demo");
  });

  it("updates code + config when the function already exists", async () => {
    let codeUpdated = false;
    let configUpdated = false;
    const lambda = mockAwsClient({
      GetFunctionCommand: async () => ({
        Configuration: { FunctionArn: "arn:aws:lambda:us-east-1:1:function:server" },
      }),
      UpdateFunctionCodeCommand: async () => {
        codeUpdated = true;
        return {};
      },
      UpdateFunctionConfigurationCommand: async () => {
        configUpdated = true;
        return {};
      },
      GetFunctionConfigurationCommand: async () => ({
        LastUpdateStatus: "Successful",
      }),
    }) as unknown as LambdaClient;
    const s3 = mockUploadableS3({ PutObjectCommand: async () => ({}) });

    const result = await ensureFunctionFromDir(lambda, s3, {
      name: "aft-demo-server",
      sourceDir,
      roleArn: "arn:aws:iam::1:role/aft-demo",
      bucket: "aft-demo-1",
      s3Key: "_aft/server.zip",
      zipPath: join(buildDir, "server-update.zip"),
      memorySize: 512,
      timeout: 10,
      environment: { NODE_ENV: "production" },
      description: "aft server",
    });

    assert.equal(result.created, false);
    assert.equal(result.arn, "arn:aws:lambda:us-east-1:1:function:server");
    assert.ok(codeUpdated);
    assert.ok(configUpdated);
  });
});

describe("ensureFunctionUrl (mock)", () => {
  it("creates a Function URL when none exists", async () => {
    let createdAuthType: string | undefined;
    const lambda = mockAwsClient({
      GetFunctionUrlConfigCommand: async () => {
        throw new Error("ResourceNotFoundException");
      },
      CreateFunctionUrlConfigCommand: async (cmd) => {
        createdAuthType = (cmd as { input?: { AuthType?: string } }).input?.AuthType;
        return { FunctionUrl: "https://abc.lambda-url.us-east-1.on.aws/" };
      },
    }) as unknown as LambdaClient;

    const url = await ensureFunctionUrl(lambda, "aft-demo-server");
    assert.equal(url, "https://abc.lambda-url.us-east-1.on.aws");
    assert.equal(createdAuthType, "AWS_IAM");
  });

  it("returns the existing URL when AuthType is already AWS_IAM", async () => {
    let updateCalls = 0;
    const lambda = mockAwsClient({
      GetFunctionUrlConfigCommand: async () => ({
        AuthType: "AWS_IAM",
        FunctionUrl: "https://existing.lambda-url.us-east-1.on.aws/",
      }),
      UpdateFunctionUrlConfigCommand: async () => {
        updateCalls += 1;
        return {};
      },
      RemovePermissionCommand: async () => ({}),
    }) as unknown as LambdaClient;

    const url = await ensureFunctionUrl(lambda, "aft-demo-server");
    assert.equal(url, "https://existing.lambda-url.us-east-1.on.aws");
    assert.equal(updateCalls, 0);
  });

  it("flips AuthType to AWS_IAM when the existing config is public", async () => {
    let updated = false;
    const lambda = mockAwsClient({
      GetFunctionUrlConfigCommand: async () => ({
        AuthType: "NONE",
        FunctionUrl: "https://existing.lambda-url.us-east-1.on.aws/",
      }),
      UpdateFunctionUrlConfigCommand: async () => {
        updated = true;
        return {};
      },
      RemovePermissionCommand: async () => ({}),
    }) as unknown as LambdaClient;

    const url = await ensureFunctionUrl(lambda, "aft-demo-server");
    assert.equal(url, "https://existing.lambda-url.us-east-1.on.aws");
    assert.ok(updated);
  });
});

describe("grantCloudFrontFunctionUrlAccess (mock)", () => {
  it("adds InvokeFunctionUrl + InvokeFunction permissions", async () => {
    const added: string[] = [];
    const lambda = mockAwsClient({
      RemovePermissionCommand: async () => ({}),
      AddPermissionCommand: async (cmd) => {
        added.push(
          (cmd as { input?: { StatementId?: string } }).input?.StatementId ?? "",
        );
        return {};
      },
    }) as unknown as LambdaClient;

    await grantCloudFrontFunctionUrlAccess(
      lambda,
      "aft-demo-server",
      "arn:aws:cloudfront::1:distribution/E1",
    );

    assert.deepEqual(added, [
      "AllowCloudFrontInvokeFunctionUrl",
      "AllowCloudFrontInvokeFunction",
    ]);
  });

  it("swallows ResourceConflictException (already granted)", async () => {
    const lambda = mockAwsClient({
      RemovePermissionCommand: async () => ({}),
      AddPermissionCommand: async () => {
        throw new Error("ResourceConflictException: already exists");
      },
    }) as unknown as LambdaClient;

    await grantCloudFrontFunctionUrlAccess(
      lambda,
      "aft-demo-server",
      "arn:aws:cloudfront::1:distribution/E1",
    );
    // Reaching here without throwing is the assertion.
  });

  it("rethrows unrelated errors", async () => {
    const lambda = mockAwsClient({
      RemovePermissionCommand: async () => ({}),
      AddPermissionCommand: async () => {
        throw new Error("AccessDenied: not authorized");
      },
    }) as unknown as LambdaClient;

    await assert.rejects(
      grantCloudFrontFunctionUrlAccess(
        lambda,
        "aft-demo-server",
        "arn:aws:cloudfront::1:distribution/E1",
      ),
      /AccessDenied/,
    );
  });
});
