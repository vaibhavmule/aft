import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { CloudFrontClient } from "@aws-sdk/client-cloudfront";
import {
  deleteCloudFrontFunctionByName,
  deleteOriginAccessControlById,
  ensureDeployPreviewRouting,
  ensureDistribution,
  ensureEnvAliasRouting,
  invalidateDistribution,
  prepareDistributionForDeletion,
  setEnvironmentOriginPath,
  setProductionOriginPath,
} from "./cloudfront.js";
import {
  mockAwsClient,
  MockNotFoundError,
  sequenceHandlers,
} from "./test-utils/mock-aws.js";

function distConfig(originPath = "/deploys/old") {
  return {
    ETag: "ETAG1",
    DistributionConfig: {
      Enabled: true,
      CallerReference: "x",
      Comment: "",
      Origins: {
        Quantity: 1,
        Items: [
          {
            Id: "s3-origin",
            DomainName: "bucket.s3.amazonaws.com",
            OriginPath: originPath,
            S3OriginConfig: { OriginAccessIdentity: "" },
          },
        ],
      },
      DefaultCacheBehavior: {
        TargetOriginId: "s3-origin",
        ViewerProtocolPolicy: "redirect-to-https",
        TrustedSigners: { Enabled: false, Quantity: 0 },
        ForwardedValues: {
          QueryString: false,
          Cookies: { Forward: "none" },
        },
        MinTTL: 0,
        FunctionAssociations: { Quantity: 1, Items: [{ EventType: "viewer-request", FunctionARN: "arn:aws:cloudfront::1:function/x" }] },
      },
    },
  };
}

describe("setProductionOriginPath (mock)", () => {
  it("updates s3-origin OriginPath", async () => {
    let path: string | undefined;
    const cf = mockAwsClient({
      GetDistributionConfigCommand: async () => distConfig(),
      UpdateDistributionCommand: async (cmd) => {
        const items = (
          cmd as {
            input?: {
              DistributionConfig?: {
                Origins?: { Items?: { OriginPath?: string }[] };
              };
            };
          }
        ).input?.DistributionConfig?.Origins?.Items;
        path = items?.[0]?.OriginPath;
        return {};
      },
    }) as unknown as CloudFrontClient;

    await setProductionOriginPath(cf, "E1", "deploys/dep_abc");
    assert.equal(path, "/deploys/dep_abc");
  });
});

describe("invalidateDistribution (mock)", () => {
  it("creates a /* invalidation", async () => {
    let paths: string[] | undefined;
    const cf = mockAwsClient({
      CreateInvalidationCommand: async (cmd) => {
        paths = (
          cmd as {
            input?: {
              InvalidationBatch?: { Paths?: { Items?: string[] } };
            };
          }
        ).input?.InvalidationBatch?.Paths?.Items;
        return { Invalidation: { Id: "I1" } };
      },
    }) as unknown as CloudFrontClient;

    await invalidateDistribution(cf, "E1");
    assert.deepEqual(paths, ["/*"]);
  });
});

describe("deleteCloudFrontFunctionByName (mock)", () => {
  it("deletes when function exists", async () => {
    let deleted = false;
    const cf = mockAwsClient({
      DescribeFunctionCommand: async () => ({ ETag: "FN1" }),
      DeleteFunctionCommand: async () => {
        deleted = true;
        return {};
      },
    }) as unknown as CloudFrontClient;

    assert.equal(await deleteCloudFrontFunctionByName(cf, "aft-fn"), true);
    assert.equal(deleted, true);
  });

  it("returns false when function is missing", async () => {
    const cf = mockAwsClient({
      DescribeFunctionCommand: async () => {
        throw new Error("NoSuchFunctionExists");
      },
    }) as unknown as CloudFrontClient;

    assert.equal(await deleteCloudFrontFunctionByName(cf, "missing"), false);
  });
});

describe("deleteOriginAccessControlById (mock)", () => {
  it("deletes when OAC exists", async () => {
    let deletedId: string | undefined;
    const cf = mockAwsClient({
      GetOriginAccessControlCommand: async () => ({ ETag: "O1" }),
      DeleteOriginAccessControlCommand: async (cmd) => {
        deletedId = (cmd as { input?: { Id?: string } }).input?.Id;
        return {};
      },
    }) as unknown as CloudFrontClient;

    assert.equal(await deleteOriginAccessControlById(cf, "OAC123"), true);
    assert.equal(deletedId, "OAC123");
  });

  it("returns false when OAC is missing", async () => {
    const cf = mockAwsClient({
      GetOriginAccessControlCommand: async () => {
        throw new MockNotFoundError("NoSuchOriginAccessControl");
      },
    }) as unknown as CloudFrontClient;

    assert.equal(await deleteOriginAccessControlById(cf, "missing"), false);
  });
});

describe("ensureDistribution (mock)", () => {
  it("creates a new distribution with a fresh OAC when no existingId", async () => {
    let createdConfig: Record<string, unknown> | undefined;
    const cf = mockAwsClient({
      ListOriginAccessControlsCommand: async () => ({
        OriginAccessControlList: { Items: [] },
      }),
      CreateOriginAccessControlCommand: async () => ({
        OriginAccessControl: { Id: "NEWOAC1" },
      }),
      CreateDistributionCommand: async (cmd) => {
        createdConfig = (
          cmd as { input?: { DistributionConfig?: Record<string, unknown> } }
        ).input?.DistributionConfig;
        return {
          Distribution: {
            Id: "E1",
            DomainName: "d1.cloudfront.net",
            ARN: "arn:aws:cloudfront::1:distribution/E1",
          },
        };
      },
    }) as unknown as CloudFrontClient;

    const result = await ensureDistribution(cf, {
      bucket: "aft-demo-1",
      region: "us-east-1",
      project: "demo",
      spa: true,
    });

    assert.equal(result.created, true);
    assert.equal(result.oacId, "NEWOAC1");
    const items = (createdConfig?.Origins as { Items?: { Id: string }[] })?.Items;
    assert.deepEqual(
      items?.map((i) => i.Id),
      ["s3-origin", "s3-origin-raw"],
    );
    assert.ok(createdConfig?.CustomErrorResponses);
  });

  it("reuses OAC id embedded in an existing distribution's config", async () => {
    const cf = mockAwsClient({
      GetDistributionCommand: async () => ({
        Distribution: {
          Id: "E1",
          DomainName: "d1.cloudfront.net",
          ARN: "arn:aws:cloudfront::1:distribution/E1",
          DistributionConfig: {
            Origins: {
              Items: [{ OriginAccessControlId: "EXISTING-OAC" }],
            },
          },
        },
      }),
    }) as unknown as CloudFrontClient;

    const result = await ensureDistribution(cf, {
      bucket: "aft-demo-1",
      region: "us-east-1",
      project: "demo",
      spa: true,
      existingId: "E1",
    });

    assert.equal(result.created, false);
    assert.equal(result.oacId, "EXISTING-OAC");
  });
});

function cloudFrontFunctionMock(arn: string, createFromMissing = false) {
  return {
    DescribeFunctionCommand: createFromMissing
      ? sequenceHandlers(
          async () => {
            throw new Error("NoSuchFunctionExists");
          },
          async () => ({ ETag: "FN-ETAG-2" }),
        )
      : async () => ({ ETag: "FN-ETAG" }),
    CreateFunctionCommand: async () => ({}),
    UpdateFunctionCommand: async () => ({}),
    PublishFunctionCommand: async () => ({
      FunctionSummary: { FunctionMetadata: { FunctionARN: arn } },
    }),
  };
}

describe("ensureEnvAliasRouting (mock)", () => {
  const envFnArn = "arn:aws:cloudfront::1:function/aft-env-demo";

  it("adds the env origin + behavior + function on first call", async () => {
    let updated: Record<string, unknown> | undefined;
    const cf = mockAwsClient({
      ...cloudFrontFunctionMock(envFnArn, true),
      GetDistributionConfigCommand: async () => ({
        ETag: "ETAG1",
        DistributionConfig: {
          Origins: {
            Quantity: 1,
            Items: [
              {
                Id: "s3-origin",
                DomainName: "bucket.s3.amazonaws.com",
                OriginAccessControlId: "OAC1",
              },
            ],
          },
        },
      }),
      UpdateDistributionCommand: async (cmd) => {
        updated = (
          cmd as { input?: { DistributionConfig?: Record<string, unknown> } }
        ).input?.DistributionConfig;
        return {};
      },
    }) as unknown as CloudFrontClient;

    await ensureEnvAliasRouting(cf, {
      distributionId: "E1",
      project: "demo",
      env: "staging",
    });

    const origins = (updated?.Origins as { Items?: { Id: string; CustomHeaders?: { Quantity: number } }[] })?.Items;
    const envOrigin = origins?.find((o) => o.Id === "s3-origin-env-staging");
    assert.ok(envOrigin);
    // UpdateDistribution rejects origins missing OriginCustomHeaders.
    assert.equal(envOrigin?.CustomHeaders?.Quantity, 0);
    const behaviors = (updated?.CacheBehaviors as { Items?: { PathPattern: string; TargetOriginId: string; SmoothStreaming?: boolean }[] })?.Items;
    const behavior = behaviors?.find((b) => b.PathPattern === "e/staging*");
    assert.equal(behavior?.TargetOriginId, "s3-origin-env-staging");
    // UpdateDistribution rejects behaviors missing SmoothStreaming.
    assert.equal(behavior?.SmoothStreaming, false);
  });

  it("is a no-op when already fully wired (idempotent)", async () => {
    let updateCalls = 0;
    const cf = mockAwsClient({
      ...cloudFrontFunctionMock(envFnArn),
      GetDistributionConfigCommand: async () => ({
        ETag: "ETAG1",
        DistributionConfig: {
          Origins: {
            Quantity: 2,
            Items: [
              {
                Id: "s3-origin",
                DomainName: "bucket.s3.amazonaws.com",
                OriginAccessControlId: "OAC1",
              },
              {
                Id: "s3-origin-env-staging",
                DomainName: "bucket.s3.amazonaws.com",
                OriginAccessControlId: "OAC1",
                OriginPath: "",
              },
            ],
          },
          CacheBehaviors: {
            Quantity: 1,
            Items: [
              {
                PathPattern: "e/staging*",
                TargetOriginId: "s3-origin-env-staging",
                FunctionAssociations: {
                  Quantity: 1,
                  Items: [{ FunctionARN: envFnArn, EventType: "viewer-request" }],
                },
              },
            ],
          },
        },
      }),
      UpdateDistributionCommand: async () => {
        updateCalls += 1;
        return {};
      },
    }) as unknown as CloudFrontClient;

    await ensureEnvAliasRouting(cf, {
      distributionId: "E1",
      project: "demo",
      env: "staging",
    });

    assert.equal(updateCalls, 0);
  });
});

describe("ensureDeployPreviewRouting (mock)", () => {
  const previewFnArn = "arn:aws:cloudfront::1:function/aft-preview-demo";

  it("adds the s3-origin-raw origin + d/* behavior on first call", async () => {
    let updated: Record<string, unknown> | undefined;
    const cf = mockAwsClient({
      ...cloudFrontFunctionMock(previewFnArn, true),
      GetDistributionConfigCommand: async () => ({
        ETag: "ETAG1",
        DistributionConfig: {
          Origins: {
            Quantity: 1,
            Items: [
              {
                Id: "s3-origin",
                DomainName: "bucket.s3.amazonaws.com",
                OriginAccessControlId: "OAC1",
              },
            ],
          },
        },
      }),
      UpdateDistributionCommand: async (cmd) => {
        updated = (
          cmd as { input?: { DistributionConfig?: Record<string, unknown> } }
        ).input?.DistributionConfig;
        return {};
      },
    }) as unknown as CloudFrontClient;

    await ensureDeployPreviewRouting(cf, { distributionId: "E1", project: "demo" });

    const origins = (updated?.Origins as { Items?: { Id: string; CustomHeaders?: { Quantity: number } }[] })?.Items;
    const rawOrigin = origins?.find((o) => o.Id === "s3-origin-raw");
    assert.ok(rawOrigin);
    // UpdateDistribution rejects origins missing OriginCustomHeaders.
    assert.equal(rawOrigin?.CustomHeaders?.Quantity, 0);
    const behaviors = (updated?.CacheBehaviors as { Items?: { PathPattern: string; TargetOriginId: string; SmoothStreaming?: boolean }[] })?.Items;
    const behavior = behaviors?.find((b) => b.PathPattern === "d/*");
    assert.equal(behavior?.TargetOriginId, "s3-origin-raw");
    // UpdateDistribution rejects behaviors missing SmoothStreaming.
    assert.equal(behavior?.SmoothStreaming, false);
  });

  it("is a no-op when already fully wired (idempotent)", async () => {
    let updateCalls = 0;
    const cf = mockAwsClient({
      ...cloudFrontFunctionMock(previewFnArn),
      GetDistributionConfigCommand: async () => ({
        ETag: "ETAG1",
        DistributionConfig: {
          Origins: {
            Quantity: 2,
            Items: [
              {
                Id: "s3-origin",
                DomainName: "bucket.s3.amazonaws.com",
                OriginAccessControlId: "OAC1",
              },
              {
                Id: "s3-origin-raw",
                DomainName: "bucket.s3.amazonaws.com",
                OriginAccessControlId: "OAC1",
                OriginPath: "",
              },
            ],
          },
          CacheBehaviors: {
            Quantity: 1,
            Items: [
              {
                PathPattern: "d/*",
                TargetOriginId: "s3-origin-raw",
                FunctionAssociations: {
                  Quantity: 1,
                  Items: [{ FunctionARN: previewFnArn, EventType: "viewer-request" }],
                },
              },
            ],
          },
        },
      }),
      UpdateDistributionCommand: async () => {
        updateCalls += 1;
        return {};
      },
    }) as unknown as CloudFrontClient;

    await ensureDeployPreviewRouting(cf, { distributionId: "E1", project: "demo" });

    assert.equal(updateCalls, 0);
  });
});

describe("setEnvironmentOriginPath non-production env (mock)", () => {
  it("wires env alias routing then sets OriginPath on the env origin", async () => {
    const envFnArn = "arn:aws:cloudfront::1:function/aft-env-demo";
    const config = () => ({
      ETag: "ETAG1",
      DistributionConfig: {
        Origins: {
          Quantity: 2,
          Items: [
            {
              Id: "s3-origin",
              DomainName: "bucket.s3.amazonaws.com",
              OriginAccessControlId: "OAC1",
            },
            {
              Id: "s3-origin-env-staging",
              DomainName: "bucket.s3.amazonaws.com",
              OriginAccessControlId: "OAC1",
              OriginPath: "/deploys/old",
            },
          ],
        },
        CacheBehaviors: {
          Quantity: 1,
          Items: [
            {
              PathPattern: "e/staging*",
              TargetOriginId: "s3-origin-env-staging",
              FunctionAssociations: {
                Quantity: 1,
                Items: [{ FunctionARN: envFnArn, EventType: "viewer-request" }],
              },
            },
          ],
        },
      },
    });

    let updateCalls = 0;
    let finalOriginPath: string | undefined;
    const cf = mockAwsClient({
      ...cloudFrontFunctionMock(envFnArn),
      GetDistributionConfigCommand: async () => config(),
      UpdateDistributionCommand: async (cmd) => {
        updateCalls += 1;
        const items = (
          cmd as {
            input?: {
              DistributionConfig?: { Origins?: { Items?: { Id: string; OriginPath?: string }[] } };
            };
          }
        ).input?.DistributionConfig?.Origins?.Items;
        finalOriginPath = items?.find((i) => i.Id === "s3-origin-env-staging")?.OriginPath;
        return {};
      },
    }) as unknown as CloudFrontClient;

    await setEnvironmentOriginPath(cf, {
      distributionId: "E1",
      project: "demo",
      env: "staging",
      deployPrefix: "deploys/dep_new",
    });

    // ensureEnvAliasRouting is idempotent here (already wired) — only the
    // OriginPath update should trigger UpdateDistributionCommand.
    assert.equal(updateCalls, 1);
    assert.equal(finalOriginPath, "/deploys/dep_new");
  });
});

describe("prepareDistributionForDeletion (mock)", () => {
  it("disables distribution and swaps to dummy origin", async () => {
    let enabled: boolean | undefined;
    let originId: string | undefined;
    const cf = mockAwsClient({
      GetDistributionConfigCommand: async () => distConfig(),
      UpdateDistributionCommand: async (cmd) => {
        const config = (
          cmd as {
            input?: {
              DistributionConfig?: {
                Enabled?: boolean;
                Origins?: { Items?: { Id?: string }[] };
                DefaultCacheBehavior?: { TargetOriginId?: string };
              };
            };
          }
        ).input?.DistributionConfig;
        enabled = config?.Enabled;
        originId = config?.Origins?.Items?.[0]?.Id;
        assert.equal(config?.DefaultCacheBehavior?.TargetOriginId, "dummy-origin");
        return {};
      },
    }) as unknown as CloudFrontClient;

    await prepareDistributionForDeletion(cf, "E1");
    assert.equal(enabled, false);
    assert.equal(originId, "dummy-origin");
  });
});
