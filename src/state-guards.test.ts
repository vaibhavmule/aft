import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  assertModeCompatible,
  assertSsrAllowsEnv,
  assertStateAccount,
  checkpointState,
  destroyHintAfterPartialDeploy,
} from "./state-guards.js";
import { dynamoTableLiveStatus } from "./destroy-verify.js";
import { formatAwsResourcePlan } from "./aws-plan.js";
import { assertDestroyableState } from "./destroy-project.js";
import type { AftState } from "./config.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempCwd() {
  const dir = mkdtempSync(join(tmpdir(), "aft-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("assertStateAccount", () => {
  it("allows legacy state without accountId", () => {
    assert.doesNotThrow(() =>
      assertStateAccount({ bucket: "b", region: "us-east-1" }, "111"),
    );
  });

  it("allows matching account", () => {
    assert.doesNotThrow(() =>
      assertStateAccount(
        { bucket: "b", region: "us-east-1", accountId: "111" },
        "111",
      ),
    );
  });

  it("rejects mismatched account", () => {
    assert.throws(
      () =>
        assertStateAccount(
          { bucket: "b", region: "us-east-1", accountId: "111" },
          "222",
        ),
      /account 111.*222/s,
    );
  });
});

describe("assertModeCompatible", () => {
  const ssrState: AftState = {
    bucket: "b",
    region: "us-east-1",
    distributionId: "E1",
    mode: "ssr",
  };

  it("blocks static deploy over SSR stack", () => {
    assert.throws(
      () => assertModeCompatible(ssrState, "static"),
      /destroy --yes/,
    );
  });

  it("blocks SSR deploy over static stack", () => {
    assert.throws(
      () =>
        assertModeCompatible(
          {
            bucket: "b",
            region: "us-east-1",
            distributionId: "E1",
            mode: "static",
          },
          "ssr",
        ),
      /currently static/,
    );
  });

  it("infers static when mode missing but has bucket", () => {
    assert.throws(
      () =>
        assertModeCompatible(
          { bucket: "b", region: "us-east-1", distributionId: "E1" },
          "ssr",
        ),
      /currently static/,
    );
  });

  it("infers ssr from serverFunctionName when mode missing", () => {
    assert.throws(
      () =>
        assertModeCompatible(
          {
            bucket: "b",
            region: "us-east-1",
            distributionId: "E1",
            serverFunctionName: "aft-x-server",
          },
          "static",
        ),
      /currently ssr/,
    );
  });

  it("allows same mode", () => {
    assert.doesNotThrow(() => assertModeCompatible(ssrState, "ssr"));
  });

  it("allows empty state", () => {
    assert.doesNotThrow(() => assertModeCompatible(null, "static"));
  });
});

describe("assertSsrAllowsEnv", () => {
  it("allows production", () => {
    assert.doesNotThrow(() => assertSsrAllowsEnv("production"));
  });

  it("rejects staging", () => {
    assert.throws(() => assertSsrAllowsEnv("staging"), /static\/SPA only/);
  });
});

describe("checkpointState", () => {
  it("writes mergeable .aft/state.json for partial deploy", () => {
    const cwd = tempCwd();
    const first = checkpointState(
      {
        bucket: "aft-partial",
        region: "us-east-1",
        accountId: "999",
        mode: "static",
      },
      cwd,
    );
    assert.equal(first.bucket, "aft-partial");
    assert.equal(first.accountId, "999");

    const second = checkpointState(
      {
        bucket: "aft-partial",
        region: "us-east-1",
        accountId: "999",
        mode: "static",
        distributionId: "ENEW",
        domainName: "d123.cloudfront.net",
      },
      cwd,
    );
    assert.equal(second.distributionId, "ENEW");
    assert.equal(second.bucket, "aft-partial");

    const onDisk = JSON.parse(
      readFileSync(join(cwd, ".aft", "state.json"), "utf8"),
    );
    assert.equal(onDisk.distributionId, "ENEW");
    assert.equal(onDisk.accountId, "999");
    assert.ok(existsSync(join(cwd, ".aft", "state.json")));
  });

  it("preserves prior fields when merging", () => {
    const cwd = tempCwd();
    checkpointState(
      {
        bucket: "b",
        region: "us-east-1",
        mode: "ssr",
        cacheTableName: "t1",
        serverFunctionName: "fn",
      },
      cwd,
    );
    const next = checkpointState(
      {
        bucket: "b",
        region: "us-east-1",
        mode: "ssr",
        distributionId: "E1",
      },
      cwd,
    );
    assert.equal(next.cacheTableName, "t1");
    assert.equal(next.serverFunctionName, "fn");
    assert.equal(next.distributionId, "E1");
  });
});

describe("destroyHintAfterPartialDeploy", () => {
  it("mentions aft destroy", () => {
    assert.match(destroyHintAfterPartialDeploy(), /aft destroy --yes/);
  });
});

describe("assertDestroyableState", () => {
  it("rejects empty state", () => {
    assert.throws(() => assertDestroyableState(null), /Nothing to destroy/);
  });

  it("accepts bucket-only checkpoint", () => {
    assert.doesNotThrow(() =>
      assertDestroyableState({
        bucket: "aft-x",
        region: "us-east-1",
      }),
    );
  });

  it("accepts distribution-only state", () => {
    assert.doesNotThrow(() =>
      assertDestroyableState({
        bucket: "",
        region: "us-east-1",
        distributionId: "E1",
      } as AftState),
    );
  });
});

describe("dynamoTableLiveStatus", () => {
  it("treats DELETING as absent", () => {
    assert.deepEqual(dynamoTableLiveStatus("DELETING"), {
      exists: false,
      note: "deleting",
    });
  });

  it("treats ACTIVE as present", () => {
    assert.deepEqual(dynamoTableLiveStatus("ACTIVE"), { exists: true });
  });
});

describe("formatAwsResourcePlan", () => {
  it("lists DynamoDB for SSR", () => {
    assert.match(formatAwsResourcePlan("ssr"), /DynamoDB/);
    assert.match(formatAwsResourcePlan("ssr"), /Lambda/);
  });

  it("does not list DynamoDB for static", () => {
    assert.doesNotMatch(formatAwsResourcePlan("static"), /DynamoDB/);
    assert.match(formatAwsResourcePlan("static"), /S3 bucket/);
  });
});
