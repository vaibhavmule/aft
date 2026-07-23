import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  assertCloudFrontCreateAccess,
  isCloudFrontVerificationError,
} from "./cloudfront-preflight.js";
import { mockAwsClient } from "./test-utils/mock-aws.js";
import type { CloudFrontClient } from "@aws-sdk/client-cloudfront";

const prevHome = process.env.AFT_HOME;
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aft-cf-"));
  process.env.AFT_HOME = home;
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  if (prevHome === undefined) delete process.env.AFT_HOME;
  else process.env.AFT_HOME = prevHome;
});

describe("assertCloudFrontCreateAccess (mock)", () => {
  it("skips CreateDistribution when account is cached ok", async () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "capabilities.json"),
      JSON.stringify({
        accounts: {
          "111": { cloudFrontCreate: true, checkedAt: new Date().toISOString() },
        },
      }) + "\n",
    );

    let createCalls = 0;
    const cf = mockAwsClient({
      CreateDistributionCommand: async () => {
        createCalls += 1;
        return {};
      },
    }) as unknown as CloudFrontClient;

    await assertCloudFrontCreateAccess(cf, "111");
    assert.equal(createCalls, 0);
  });

  it("throws when CreateDistribution hits verification block", async () => {
    const cf = mockAwsClient({
      CreateDistributionCommand: async () => {
        throw new Error(
          "Your account must be verified before you can add new CloudFront resources.",
        );
      },
    }) as unknown as CloudFrontClient;

    await assert.rejects(
      () => assertCloudFrontCreateAccess(cf, "999"),
      /must be verified/,
    );
  });
});

describe("isCloudFrontVerificationError", () => {
  it("detects verification AccessDenied", () => {
    assert.equal(
      isCloudFrontVerificationError(
        new Error(
          "Your account must be verified before you can add new CloudFront resources.",
        ),
      ),
      true,
    );
  });

  it("ignores unrelated AccessDenied", () => {
    assert.equal(
      isCloudFrontVerificationError(new Error("AccessDenied: s3:PutObject")),
      false,
    );
  });
});
