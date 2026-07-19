import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ENV,
  ENV_ALIAS_FUNCTION_CODE,
  environmentUrl,
  envOriginId,
  isProductionEnv,
  normalizeEnv,
} from "./environments.js";

describe("environments", () => {
  it("normalizes and defaults to production", () => {
    assert.equal(normalizeEnv(undefined), DEFAULT_ENV);
    assert.equal(normalizeEnv(" Staging "), "staging");
    assert.equal(normalizeEnv("my_dev"), "my-dev");
    assert.equal(isProductionEnv("production"), true);
    assert.equal(isProductionEnv("staging"), false);
  });

  it("rejects bad names", () => {
    assert.throws(() => normalizeEnv(""));
    assert.throws(() => normalizeEnv("!!!"));
    assert.throws(() => normalizeEnv("9staging"));
  });

  it("builds env URLs and origin ids", () => {
    assert.equal(
      environmentUrl("d.cloudfront.net", "production"),
      "https://d.cloudfront.net",
    );
    assert.equal(
      environmentUrl("d.cloudfront.net", "staging"),
      "https://d.cloudfront.net/e/staging/",
    );
    assert.equal(envOriginId("production"), "s3-origin");
    assert.equal(envOriginId("staging"), "s3-origin-env-staging");
  });

  it("exports env alias function that strips /e/{env}", () => {
    assert.match(ENV_ALIAS_FUNCTION_CODE, /\\\/e\\\//);
    assert.match(ENV_ALIAS_FUNCTION_CODE, /index\.html/);
  });
});
