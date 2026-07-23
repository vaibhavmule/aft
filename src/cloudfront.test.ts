import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { CloudFrontClient } from "@aws-sdk/client-cloudfront";
import {
  deleteCloudFrontFunctionByName,
  deleteOriginAccessControlById,
  invalidateDistribution,
  prepareDistributionForDeletion,
  setProductionOriginPath,
} from "./cloudfront.js";
import { mockAwsClient, MockNotFoundError } from "./test-utils/mock-aws.js";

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
