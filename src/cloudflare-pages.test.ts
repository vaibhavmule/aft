import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { aftPagesProjectName } from "./cloudflare-pages.js";
import { resolveCloudflareAuth } from "./cloudflare-auth.js";

describe("aftPagesProjectName", () => {
  it("normalizes to pages-safe slug", () => {
    assert.equal(aftPagesProjectName("aft-page"), "aft-page");
    assert.equal(aftPagesProjectName("My App!!"), "my-app");
  });
});

describe("resolveCloudflareAuth", () => {
  it("accepts env token + account id", () => {
    const prevT = process.env.CLOUDFLARE_API_TOKEN;
    const prevA = process.env.CLOUDFLARE_ACCOUNT_ID;
    try {
      process.env.CLOUDFLARE_API_TOKEN = "tok_test";
      process.env.CLOUDFLARE_ACCOUNT_ID = "acc_test";
      const auth = resolveCloudflareAuth();
      assert.equal(auth.apiToken, "tok_test");
      assert.equal(auth.accountId, "acc_test");
    } finally {
      if (prevT === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = prevT;
      if (prevA === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
      else process.env.CLOUDFLARE_ACCOUNT_ID = prevA;
    }
  });

  it("requires account id even when a token is present", () => {
    const prevT = process.env.CLOUDFLARE_API_TOKEN;
    const prevA = process.env.CLOUDFLARE_ACCOUNT_ID;
    const prevCf = process.env.CF_ACCOUNT_ID;
    try {
      process.env.CLOUDFLARE_API_TOKEN = "tok_test";
      delete process.env.CLOUDFLARE_ACCOUNT_ID;
      delete process.env.CF_ACCOUNT_ID;
      assert.throws(() => resolveCloudflareAuth(), /CLOUDFLARE_ACCOUNT_ID/);
    } finally {
      if (prevT === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = prevT;
      if (prevA === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
      else process.env.CLOUDFLARE_ACCOUNT_ID = prevA;
      if (prevCf === undefined) delete process.env.CF_ACCOUNT_ID;
      else process.env.CF_ACCOUNT_ID = prevCf;
    }
  });
});
