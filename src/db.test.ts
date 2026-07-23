import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  archiveProject,
  listProjects,
  resetDbCacheForTests,
  upsertProject,
} from "./db.js";

const prevHome = process.env.AFT_HOME;
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aft-db-"));
  process.env.AFT_HOME = home;
  resetDbCacheForTests();
});

afterEach(() => {
  resetDbCacheForTests();
  rmSync(home, { recursive: true, force: true });
  if (prevHome === undefined) delete process.env.AFT_HOME;
  else process.env.AFT_HOME = prevHome;
});

describe("db workset (AFT_HOME)", () => {
  it("upserts a project and lists it", () => {
    const row = upsertProject({
      name: "hello",
      path: "/tmp/hello",
      region: "us-east-1",
      framework: "static",
      bucket: "aft-hello",
      distributionId: "E1",
      domain: "d.cloudfront.net",
    });
    assert.ok(row.id.startsWith("proj_"));
    const listed = listProjects(false);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].name, "hello");
  });

  it("hides archived projects unless includeArchived", () => {
    const row = upsertProject({
      name: "gone",
      path: "/tmp/gone",
      region: "us-east-1",
    });
    archiveProject(row.id);
    assert.equal(listProjects(false).length, 0);
    assert.equal(listProjects(true).length, 1);
    assert.equal(listProjects(true)[0].archived, 1);
  });

  it("updates existing project by path", () => {
    const first = upsertProject({
      name: "a",
      path: "/tmp/same",
      region: "us-east-1",
    });
    const second = upsertProject({
      name: "b",
      path: "/tmp/same",
      region: "eu-west-1",
      bucket: "aft-b",
    });
    assert.equal(first.id, second.id);
    assert.equal(second.name, "b");
    assert.equal(second.region, "eu-west-1");
    assert.equal(second.bucket, "aft-b");
  });
});
