/**
 * aft — live AWS checks for destroy (before confirm + after teardown)
 *
 * Inventory from state is the plan; these probes confirm what actually
 * exists in the account so destroy is predictable and post-destroy we
 * can prove nothing remains to bill.
 */
import { HeadBucketCommand } from "@aws-sdk/client-s3";
import {
  DescribeFunctionCommand,
  GetDistributionCommand,
  ListOriginAccessControlsCommand,
} from "@aws-sdk/client-cloudfront";
import { GetFunctionCommand } from "@aws-sdk/client-lambda";
import { DescribeTableCommand } from "@aws-sdk/client-dynamodb";
import { GetQueueAttributesCommand } from "@aws-sdk/client-sqs";
import { GetRoleCommand } from "@aws-sdk/client-iam";
import { DescribeLogGroupsCommand } from "@aws-sdk/client-cloudwatch-logs";
import type { AwsClients } from "./aws.js";
import type { AftState } from "./config.js";
import { awsErrorMatches } from "./errors.js";
import {
  aftCloudFrontFunctionNames,
  aftOacNames,
  aftResourceSlug,
} from "./resource-names.js";

export type DestroyTarget = {
  /** Stable key e.g. s3:my-bucket */
  key: string;
  service: string;
  kind: string;
  id: string;
};

export type LiveCheck = DestroyTarget & {
  /** true = resource still exists in AWS */
  exists: boolean;
  note?: string;
};

export function planDestroyTargets(
  state: AftState,
  project: string,
): DestroyTarget[] {
  const mode = state.mode ?? "static";
  const targets: DestroyTarget[] = [];
  const add = (t: DestroyTarget) => {
    if (!targets.some((x) => x.key === t.key)) targets.push(t);
  };

  if (state.bucket) {
    add({
      key: `s3:${state.bucket}`,
      service: "S3",
      kind: "Bucket",
      id: state.bucket,
    });
  }
  if (state.distributionId) {
    add({
      key: `cloudfront:${state.distributionId}`,
      service: "CloudFront",
      kind: "Distribution",
      id: state.distributionId,
    });
  }

  for (const name of [
    ...(state.oacName ? [state.oacName] : []),
    ...(state.lambdaOacName ? [state.lambdaOacName] : []),
    ...aftOacNames(project),
  ]) {
    add({
      key: `oac:${name}`,
      service: "CloudFront",
      kind: "OAC",
      id: name,
    });
  }
  if (state.oacId) {
    add({
      key: `oac-id:${state.oacId}`,
      service: "CloudFront",
      kind: "OAC",
      id: state.oacId,
    });
  }
  if (state.lambdaOacId) {
    add({
      key: `oac-id:${state.lambdaOacId}`,
      service: "CloudFront",
      kind: "OAC",
      id: state.lambdaOacId,
    });
  }

  for (const name of [
    ...(state.cloudFrontFunctionNames ?? []),
    ...aftCloudFrontFunctionNames(project),
  ]) {
    add({
      key: `cf-fn:${name}`,
      service: "CloudFront",
      kind: "Function",
      id: name,
    });
  }

  if (mode === "ssr") {
    for (const name of [
      state.serverFunctionName,
      state.imageFunctionName,
      state.revalidationFunctionName,
    ].filter(Boolean) as string[]) {
      add({
        key: `lambda:${name}`,
        service: "Lambda",
        kind: "Function",
        id: name,
      });
      add({
        key: `logs:/aws/lambda/${name}`,
        service: "CloudWatch",
        kind: "Log group",
        id: `/aws/lambda/${name}`,
      });
    }
    if (state.cacheTableName) {
      add({
        key: `dynamodb:${state.cacheTableName}`,
        service: "DynamoDB",
        kind: "Table",
        id: state.cacheTableName,
      });
    }
    if (state.revalidationQueueUrl) {
      add({
        key: `sqs:${state.revalidationQueueUrl}`,
        service: "SQS",
        kind: "Queue",
        id: state.revalidationQueueUrl.split("/").pop() ?? state.revalidationQueueUrl,
      });
    }
    const roleName =
      state.lambdaRoleName ??
      `aft-${aftResourceSlug(project)}-lambda`.slice(0, 64);
    add({
      key: `iam:${roleName}`,
      service: "IAM",
      kind: "Role",
      id: roleName,
    });
  }

  return targets;
}

/**
 * Probe AWS for each planned target (read-only).
 *
 * `confirmPresentRetries` re-probes targets that report PRESENT before
 * believing them — used by the after-destroy verify, where S3's
 * HeadBucket can return stale 200s for a just-deleted bucket
 * (eventual consistency) and falsely fail the clean check.
 */
export async function checkTargetsLive(
  aws: AwsClients,
  targets: DestroyTarget[],
  opts?: { confirmPresentRetries?: number; retryDelayMs?: number },
): Promise<LiveCheck[]> {
  const retries = opts?.confirmPresentRetries ?? 0;
  const delayMs = opts?.retryDelayMs ?? 5_000;
  const oacCache = await listOacNames(aws);
  const out: LiveCheck[] = [];
  for (const t of targets) {
    let check = await probeOne(aws, t, oacCache);
    for (let i = 0; i < retries && check.exists; i++) {
      await sleep(delayMs);
      check = await probeOne(aws, t, oacCache);
    }
    out.push(check);
  }
  return out;
}

async function listOacNames(aws: AwsClients): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const listed = await aws.cloudfront.send(
      new ListOriginAccessControlsCommand({}),
    );
    for (const item of listed.OriginAccessControlList?.Items ?? []) {
      if (item.Name && item.Id) {
        map.set(item.Name, item.Id);
        map.set(item.Id, item.Name);
      }
    }
  } catch {
    // ignore — individual probes will fail soft
  }
  return map;
}

async function probeOne(
  aws: AwsClients,
  t: DestroyTarget,
  oacs: Map<string, string>,
): Promise<LiveCheck> {
  try {
    if (t.key.startsWith("s3:")) {
      await aws.s3.send(new HeadBucketCommand({ Bucket: t.id }));
      return { ...t, exists: true };
    }
    if (t.key.startsWith("cloudfront:")) {
      await aws.cloudfront.send(new GetDistributionCommand({ Id: t.id }));
      return { ...t, exists: true };
    }
    if (t.key.startsWith("oac:") || t.key.startsWith("oac-id:")) {
      const exists = oacs.has(t.id);
      return {
        ...t,
        exists,
        note: exists ? undefined : "not in account",
      };
    }
    if (t.key.startsWith("cf-fn:")) {
      await aws.cloudfront.send(
        new DescribeFunctionCommand({ Name: t.id, Stage: "DEVELOPMENT" }),
      );
      return { ...t, exists: true };
    }
    if (t.key.startsWith("lambda:")) {
      await aws.lambda.send(new GetFunctionCommand({ FunctionName: t.id }));
      return { ...t, exists: true };
    }
    if (t.key.startsWith("dynamodb:")) {
      const desc = await aws.dynamodb.send(
        new DescribeTableCommand({ TableName: t.id }),
      );
      const status = desc.Table?.TableStatus;
      const live = dynamoTableLiveStatus(status);
      return { ...t, ...live };
    }
    if (t.key.startsWith("sqs:")) {
      const url = t.key.slice("sqs:".length);
      await aws.sqs.send(
        new GetQueueAttributesCommand({
          QueueUrl: url,
          AttributeNames: ["QueueArn"],
        }),
      );
      return { ...t, exists: true };
    }
    if (t.key.startsWith("iam:")) {
      await aws.iam.send(new GetRoleCommand({ RoleName: t.id }));
      return { ...t, exists: true };
    }
    if (t.key.startsWith("logs:")) {
      const listed = await aws.logs.send(
        new DescribeLogGroupsCommand({
          logGroupNamePrefix: t.id,
          limit: 5,
        }),
      );
      const exists = (listed.logGroups ?? []).some(
        (g) => g.logGroupName === t.id,
      );
      return { ...t, exists, note: exists ? undefined : "not found" };
    }
    return { ...t, exists: false, note: "unknown target type" };
  } catch (err) {
    if (
      awsErrorMatches(
        err,
        /NotFound|NoSuch|404|does not exist|ResourceNotFound|NoSuchEntity/i,
      )
    ) {
      return { ...t, exists: false, note: "not found" };
    }
    // AccessDenied etc. — treat as unknown/still possibly present so we don't claim clean
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ...t,
      exists: true,
      note: `probe uncertain: ${msg.slice(0, 100)}`,
    };
  }
}

export function formatLiveChecks(checks: LiveCheck[], presentOnly = false) {
  const rows = presentOnly ? checks.filter((c) => c.exists) : checks;
  if (rows.length === 0) return "(none)";
  return rows
    .map((c) => {
      const mark = c.exists ? "PRESENT" : "gone   ";
      return `${mark}  ${c.service.padEnd(11)} ${c.kind}: ${c.id}${c.note && !c.exists ? ` (${c.note})` : ""}`;
    })
    .join("\n");
}

export function remainingLive(checks: LiveCheck[]) {
  return checks.filter((c) => c.exists);
}

/** DELETING tables are already on their way out — treat as absent for verify. */
export function dynamoTableLiveStatus(
  tableStatus: string | undefined,
): Pick<LiveCheck, "exists" | "note"> {
  if (!tableStatus) return { exists: false, note: "not found" };
  if (tableStatus === "DELETING") return { exists: false, note: "deleting" };
  return { exists: true };
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * After DeleteTable, poll until ResourceNotFound (Dynamo stays DELETING briefly).
 * Cap ~2 minutes so destroy verify does not false-fail.
 */
export async function waitTableGone(
  dynamodb: AwsClients["dynamodb"],
  tableName: string,
  opts?: { timeoutMs?: number; intervalMs?: number; onWait?: (msg: string) => void },
): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? 120_000;
  const intervalMs = opts?.intervalMs ?? 3_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const desc = await dynamodb.send(
        new DescribeTableCommand({ TableName: tableName }),
      );
      const status = desc.Table?.TableStatus ?? "UNKNOWN";
      opts?.onWait?.(`Waiting for DynamoDB ${tableName} (${status})…`);
      await sleep(intervalMs);
    } catch (err) {
      if (
        awsErrorMatches(err, /ResourceNotFoundException|NotFound|does not exist/i)
      ) {
        return;
      }
      throw err;
    }
  }
  throw new Error(
    `Timed out waiting for DynamoDB table ${tableName} to finish deleting`,
  );
}
