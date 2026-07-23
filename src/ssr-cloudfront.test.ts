import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { CloudFrontClient } from "@aws-sdk/client-cloudfront";
import { ensureSsrDistribution } from "./ssr-cloudfront.js";
import { mockAwsClient } from "./test-utils/mock-aws.js";

function existingSsrConfig() {
  return {
    ETag: "ETAG1",
    DistributionConfig: {
      CallerReference: "x",
      Comment: "aft Next.js SSR (OpenNext) for demo",
      Enabled: true,
      DefaultRootObject: "",
      Logging: { Enabled: false, IncludeCookies: false, Bucket: "", Prefix: "" },
      Origins: {
        Quantity: 2,
        Items: [
          {
            Id: "s3-origin",
            DomainName: "aft-demo-1.s3.amazonaws.com",
            OriginPath: "",
            OriginAccessControlId: "OLD-S3-OAC",
            S3OriginConfig: { OriginAccessIdentity: "" },
          },
          {
            Id: "server-origin",
            DomainName: "old-server.lambda-url.us-east-1.on.aws",
            OriginPath: "",
            OriginAccessControlId: "OLD-LAMBDA-OAC",
            CustomOriginConfig: {
              HTTPPort: 80,
              HTTPSPort: 443,
              OriginProtocolPolicy: "https-only",
            },
          },
        ],
      },
      DefaultCacheBehavior: {
        TargetOriginId: "server-origin",
        ViewerProtocolPolicy: "redirect-to-https",
      },
    },
  };
}

function mockOacAndFunction(overrides: Record<string, unknown> = {}) {
  return {
    ListOriginAccessControlsCommand: async () => ({
      OriginAccessControlList: {
        Items: [
          { Id: "S3OAC1", Name: "aft-demo" },
          { Id: "LambdaOAC1", Name: "aft-demo-lambda" },
        ],
      },
    }),
    DescribeFunctionCommand: async (cmd: unknown) => {
      const stage = (cmd as { input?: { Stage?: string } }).input?.Stage;
      if (stage === "LIVE") {
        return {
          FunctionSummary: {
            FunctionMetadata: {
              FunctionARN: "arn:aws:cloudfront::1:function/xfh-live",
            },
          },
        };
      }
      return { ETag: "FNETAG1" };
    },
    UpdateFunctionCommand: async () => ({ ETag: "FNETAG2" }),
    PublishFunctionCommand: async () => ({
      FunctionSummary: {
        FunctionMetadata: {
          FunctionARN: "arn:aws:cloudfront::1:function/xfh-live",
        },
      },
    }),
    ...overrides,
  };
}

describe("ensureSsrDistribution (mock)", () => {
  it("creates a new SSR distribution with OAC-backed origins", async () => {
    let createdConfig: Record<string, unknown> | undefined;
    const cf = mockAwsClient({
      ...mockOacAndFunction(),
      CreateDistributionCommand: async (cmd) => {
        createdConfig = (cmd as { input?: { DistributionConfig?: Record<string, unknown> } })
          .input?.DistributionConfig;
        return {
          Distribution: {
            Id: "E1",
            DomainName: "d1.cloudfront.net",
            ARN: "arn:aws:cloudfront::1:distribution/E1",
          },
        };
      },
    }) as unknown as CloudFrontClient;

    const result = await ensureSsrDistribution(cf, {
      bucket: "aft-demo-1",
      region: "us-east-1",
      project: "demo",
      serverFunctionHostname: "server.lambda-url.us-east-1.on.aws",
      publicBehaviors: ["/favicon.ico"],
    });

    assert.equal(result.created, true);
    assert.equal(result.id, "E1");
    assert.equal(result.oacId, "S3OAC1");
    assert.equal(result.lambdaOacId, "LambdaOAC1");

    const origins = (createdConfig?.Origins as { Items?: { Id?: string }[] })?.Items;
    assert.ok(origins?.some((o) => o.Id === "s3-origin"));
    assert.ok(origins?.some((o) => o.Id === "server-origin"));
  });

  it("updates origin hostnames/OACs on an existing distribution without dropping other fields", async () => {
    let updatedConfig: Record<string, unknown> | undefined;
    const cf = mockAwsClient({
      ...mockOacAndFunction(),
      GetDistributionConfigCommand: async () => existingSsrConfig(),
      UpdateDistributionCommand: async (cmd) => {
        updatedConfig = (
          cmd as { input?: { DistributionConfig?: Record<string, unknown> } }
        ).input?.DistributionConfig;
        return {};
      },
      GetDistributionCommand: async () => ({
        Distribution: {
          Id: "E1",
          DomainName: "d1.cloudfront.net",
          ARN: "arn:aws:cloudfront::1:distribution/E1",
        },
      }),
    }) as unknown as CloudFrontClient;

    const result = await ensureSsrDistribution(cf, {
      bucket: "aft-demo-1",
      region: "us-east-1",
      project: "demo",
      serverFunctionHostname: "new-server.lambda-url.us-east-1.on.aws",
      publicBehaviors: ["/favicon.ico"],
      existingId: "E1",
    });

    assert.equal(result.created, false);
    // Preserves unrelated fields from the fetched config (not rebuilt from scratch).
    assert.equal(updatedConfig?.Comment, "aft Next.js SSR (OpenNext) for demo");
    assert.ok(updatedConfig?.Logging);

    const origins = (updatedConfig?.Origins as { Items?: { Id?: string; DomainName?: string; OriginAccessControlId?: string }[] })
      ?.Items;
    const server = origins?.find((o) => o.Id === "server-origin");
    assert.equal(server?.DomainName, "new-server.lambda-url.us-east-1.on.aws");
    assert.equal(server?.OriginAccessControlId, "LambdaOAC1");
    const s3 = origins?.find((o) => o.Id === "s3-origin");
    assert.equal(s3?.OriginAccessControlId, "S3OAC1");
  });
});
