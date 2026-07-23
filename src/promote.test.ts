import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { CloudFrontClient } from "@aws-sdk/client-cloudfront";
import { assertRollbackable, promoteDeploy } from "./promote.js";
import {
  recordDeployment,
  resetDbCacheForTests,
  upsertProject,
} from "./db.js";
import { loadState } from "./config.js";
import { mockAwsClient } from "./test-utils/mock-aws.js";
import type { AftState } from "./config.js";

const prevHome = process.env.AFT_HOME;
let home: string;
let cwd: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aft-promote-home-"));
  cwd = mkdtempSync(join(tmpdir(), "aft-promote-cwd-"));
  process.env.AFT_HOME = home;
  resetDbCacheForTests();
});

afterEach(() => {
  resetDbCacheForTests();
  rmSync(home, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
  if (prevHome === undefined) delete process.env.AFT_HOME;
  else process.env.AFT_HOME = prevHome;
});

describe("assertRollbackable (no AWS)", () => {
  const base: AftState = {
    bucket: "b",
    region: "us-east-1",
    distributionId: "E1",
    domainName: "d123.cloudfront.net",
    mode: "static",
  };

  it("requires CloudFront in state", () => {
    assert.throws(
      () =>
        assertRollbackable(
          { bucket: "b", region: "us-east-1" },
          "dep_1",
          undefined,
        ),
      /No CloudFront/,
    );
  });

  it("rejects SSR mode", () => {
    assert.throws(
      () => assertRollbackable({ ...base, mode: "ssr" }, "dep_1", undefined),
      /not supported for Next.js SSR/,
    );
  });

  it("rejects unknown deploy id", () => {
    assert.throws(
      () => assertRollbackable(base, "dep_does_not_exist_zzz", undefined),
      /Unknown deploy/,
    );
  });
});

function productionDistConfig(originPath = "/deploys/dep_other") {
  return {
    ETag: "ETAG",
    DistributionConfig: {
      Enabled: true,
      CallerReference: "x",
      Comment: "",
      Origins: {
        Quantity: 1,
        Items: [
          {
            Id: "s3-origin",
            DomainName: "aft-hello.s3.amazonaws.com",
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
      },
    },
  };
}

describe("promoteDeploy (mock CF + temp DB)", () => {
  it("points production at a prior deploy and saves accountId", async () => {
    const project = upsertProject({
      name: "hello",
      path: cwd,
      region: "us-east-1",
      bucket: "aft-hello",
      distributionId: "E1",
      domain: "d123.cloudfront.net",
    });

    const deploy = recordDeployment({
      projectId: project.id,
      id: "dep_oldpromo01",
      status: "success",
      url: "https://d123.cloudfront.net/",
      previewUrl: "https://d123.cloudfront.net/d/dep_oldpromo01/",
      s3Prefix: "deploys/dep_oldpromo01",
      isCurrent: false,
      environment: "production",
      bytesUploaded: 10,
      durationMs: 100,
    });

    const state: AftState = {
      projectId: project.id,
      bucket: "aft-hello",
      region: "us-east-1",
      distributionId: "E1",
      domainName: "d123.cloudfront.net",
      mode: "static",
      currentDeployId: "dep_other",
    };

    let updatedPath: string | undefined;
    const cf = mockAwsClient({
      GetDistributionConfigCommand: async () => productionDistConfig(),
      UpdateDistributionCommand: async (command) => {
        const c = command as {
          input?: {
            DistributionConfig?: {
              Origins?: { Items?: Array<{ OriginPath?: string }> };
            };
          };
        };
        updatedPath =
          c.input?.DistributionConfig?.Origins?.Items?.[0]?.OriginPath;
        return {};
      },
      CreateInvalidationCommand: async () => ({
        Invalidation: { Id: "I1" },
      }),
    }) as unknown as CloudFrontClient;

    const result = await promoteDeploy({
      cf,
      state,
      projectId: project.id,
      projectName: "hello",
      deployId: deploy.id,
      env: "production",
      cwd,
      accountId: "111122223333",
    });

    assert.equal(result.deployId, deploy.id);
    assert.equal(result.env, "production");
    assert.equal(result.envUrl, "https://d123.cloudfront.net");
    assert.equal(result.previousDeployId, "dep_other");
    assert.equal(updatedPath, "/deploys/dep_oldpromo01");

    const saved = loadState(cwd);
    assert.equal(saved?.currentDeployId, deploy.id);
    assert.equal(saved?.accountId, "111122223333");
    assert.equal(saved?.currentByEnv?.production, deploy.id);

    const raw = JSON.parse(
      readFileSync(join(cwd, ".aft", "state.json"), "utf8"),
    );
    assert.equal(raw.accountId, "111122223333");
  });

  it("rejects promote when accountId mismatches", async () => {
    const project = upsertProject({
      name: "hello",
      path: cwd,
      region: "us-east-1",
    });
    const deploy = recordDeployment({
      projectId: project.id,
      id: "dep_acctcheck1",
      status: "success",
      s3Prefix: "deploys/dep_acctcheck1",
      bytesUploaded: 1,
      durationMs: 1,
    });

    await assert.rejects(
      () =>
        promoteDeploy({
          cf: mockAwsClient({}) as unknown as CloudFrontClient,
          state: {
            projectId: project.id,
            bucket: "b",
            region: "us-east-1",
            distributionId: "E1",
            domainName: "d.cloudfront.net",
            mode: "static",
            accountId: "111",
          },
          projectId: project.id,
          projectName: "hello",
          deployId: deploy.id,
          cwd,
          accountId: "222",
        }),
      /account 111.*222/s,
    );
  });
});
