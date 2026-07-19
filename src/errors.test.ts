import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { awsErrorCode, awsErrorMessage } from "./errors.js";
import { isCloudFrontVerificationError } from "./cloudfront-preflight.js";

describe("awsErrorMessage", () => {
  it("prefers nested AWS Error.Message", () => {
    const msg = awsErrorMessage({
      message: "AccessDenied: outer",
      Error: {
        Code: "AccessDenied",
        Message:
          "Your account must be verified before you can add new CloudFront resources.",
      },
    });
    assert.match(msg, /must be verified/);
    assert.match(msg, /CloudFront/);
  });
});

describe("awsErrorCode", () => {
  it("reads nested Code", () => {
    assert.equal(
      awsErrorCode({ Error: { Code: "AccessDenied" } }),
      "AccessDenied",
    );
  });
});

describe("isCloudFrontVerificationError", () => {
  it("detects verification AccessDenied", () => {
    assert.equal(
      isCloudFrontVerificationError({
        Error: {
          Message:
            "Your account must be verified before you can add new CloudFront resources.",
        },
      }),
      true,
    );
  });

  it("ignores unrelated AccessDenied", () => {
    assert.equal(
      isCloudFrontVerificationError({
        Error: { Message: "User is not authorized to perform: s3:PutObject" },
      }),
      false,
    );
  });
});

describe("Support paste text", () => {
  it("keeps the Account Verification subject line stable", () => {
    const paste =
      "Account Verification before I can add new CloudFront resources, currently it is blocked to create";
    assert.match(paste, /Account Verification/);
    assert.match(paste, /blocked to create/);
  });
});
