import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { functionUrlHostname, safeFunctionName } from "./lambda.js";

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
