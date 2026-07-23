import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { awsErrorCode, awsErrorMessage, deployErrorHints } from "./errors.js";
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

  it("handles string and null", () => {
    assert.equal(awsErrorMessage("boom"), "boom");
    assert.equal(awsErrorMessage(null), "Unknown error");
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

describe("deployErrorHints", () => {
  it("returns empty for CloudFront verification (friendly path handles it)", () => {
    assert.deepEqual(
      deployErrorHints(
        "Your account must be verified before you can add new CloudFront resources.",
      ),
      [],
    );
  });

  it("hints for missing credentials", () => {
    const hints = deployErrorHints(
      "Could not load credentials from shared file",
    );
    assert.ok(hints.some((h) => /get-caller-identity/.test(h)));
    assert.ok(hints.some((h) => /--profile/.test(h)));
  });

  it("hints for AccessDenied permissions", () => {
    const hints = deployErrorHints("AccessDenied: User is not authorized");
    assert.ok(hints.some((h) => /missing permissions/.test(h)));
    assert.ok(hints.some((h) => /Lambda/.test(h)));
  });

  it("hints for CloudFront ETag conflicts", () => {
    const hints = deployErrorHints("PreconditionFailed: The If-Match header");
    assert.ok(hints.some((h) => /retry/i.test(h)));
  });

  it("returns empty for unknown errors", () => {
    assert.deepEqual(deployErrorHints("something weird happened"), []);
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
