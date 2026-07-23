import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { newDeployId, newProjectId } from "./ids.js";

describe("ids", () => {
  it("creates proj_ and dep_ prefixed ids", () => {
    assert.match(newProjectId(), /^proj_[a-f0-9]{12}$/);
    assert.match(newDeployId(), /^dep_[a-f0-9]{12}$/);
  });

  it("creates unique values", () => {
    assert.notEqual(newProjectId(), newProjectId());
    assert.notEqual(newDeployId(), newDeployId());
  });
});
