import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  aftCloudFrontFunctionNames,
  aftLambdaOacName,
  aftOacName,
  aftOacNames,
  aftPreviewFunctionName,
  aftResourceSlug,
  aftXfhFunctionName,
} from "./resource-names.js";

describe("resource-names", () => {
  it("slugs project names consistently", () => {
    assert.equal(aftResourceSlug("Hello World"), "hello-world");
    assert.equal(aftOacName("executive"), "aft-executive");
    assert.equal(aftLambdaOacName("executive"), "aft-executive-lambda");
    assert.equal(aftPreviewFunctionName("my-app"), "aft-preview-my-app");
    assert.equal(aftXfhFunctionName("next-ssr"), "aft-next-ssr-xfh");
  });

  it("lists destroy targets for a project", () => {
    const oacs = aftOacNames("hello");
    assert.deepEqual(oacs, ["aft-hello", "aft-hello-lambda"]);
    const fns = aftCloudFrontFunctionNames("hello");
    assert.ok(fns.includes("aft-preview-hello"));
    assert.ok(fns.includes("aft-env-hello"));
    assert.ok(fns.includes("aft-hello-xfh"));
  });
});
