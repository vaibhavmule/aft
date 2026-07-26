/**
 * aft — shared stack teardown (CLI + workset UI)
 *
 * Flow:
 * 1. Plan targets from state + project naming
 * 2. Live AWS probe (BEFORE) — what actually exists
 * 3. Delete in safe order
 * 4. Live AWS probe (AFTER) — prove nothing remains to bill
 * 5. Archive local workset only if verification is clean
 */
import { existsSync, unlinkSync } from "node:fs";
import { DeleteFunctionCommand } from "@aws-sdk/client-lambda";
import { DeleteTableCommand } from "@aws-sdk/client-dynamodb";
import { DeleteQueueCommand } from "@aws-sdk/client-sqs";
import {
  DeleteRoleCommand,
  DeleteRolePolicyCommand,
  DetachRolePolicyCommand,
} from "@aws-sdk/client-iam";
import { DeleteLogGroupCommand } from "@aws-sdk/client-cloudwatch-logs";
import { createAwsClients, type AwsClients } from "./aws.js";
import { loadConfig, loadState, statePath, type AftState } from "./config.js";
import { archiveProject, getProjectByPath } from "./db.js";
import { deleteBucket } from "./s3.js";
import {
  deleteCloudFrontFunctionByName,
  deleteDistribution,
  deleteOriginAccessControlById,
  deleteOriginAccessControlByName,
  prepareDistributionForDeletion,
  waitDistributionDeployed,
} from "./cloudfront.js";
import {
  aftCloudFrontFunctionNames,
  aftOacNames,
  aftResourceSlug,
} from "./resource-names.js";
import {
  checkTargetsLive,
  planDestroyTargets,
  remainingLive,
  waitTableGone,
  type LiveCheck,
} from "./destroy-verify.js";
import { assertStateAccount } from "./state-guards.js";
import { awsErrorMatches } from "./errors.js";

export type DestroyProgress = (message: string) => void;

export type DestroyResult = {
  archivedProjectId?: string;
  mode: "static" | "ssr";
  bucket?: string;
  distributionId?: string;
  deleted: string[];
  before: LiveCheck[];
  after: LiveCheck[];
  verifiedClean: boolean;
  remaining: LiveCheck[];
  accountId: string;
};

export function assertDestroyableState(
  state: AftState | null,
): asserts state is AftState {
  if (!state?.bucket && !state?.distributionId) {
    throw new Error("Nothing to destroy — no .aft/state.json found.");
  }
}

/** Read-only: plan + live probe for confirmation screens. */
export async function previewDestroy(opts: {
  cwd: string;
  profile?: string;
}): Promise<{
  project: string;
  mode: "static" | "ssr";
  accountId: string;
  before: LiveCheck[];
  presentCount: number;
}> {
  const config = loadConfig(opts.cwd);
  const state = loadState(opts.cwd);
  assertDestroyableState(state);
  const project = config?.name ?? opts.cwd.split("/").pop() ?? "app";
  const mode = state.mode ?? "static";
  const aws = await createAwsClients({
    region: state.region ?? config?.region,
    profile: opts.profile,
  });
  assertStateAccount(state, aws.accountId);
  const targets = planDestroyTargets(state, project);
  const before = await checkTargetsLive(aws, targets);
  return {
    project,
    mode,
    accountId: aws.accountId,
    before,
    presentCount: remainingLive(before).length,
  };
}

export async function destroyProject(opts: {
  cwd: string;
  profile?: string;
  onProgress?: DestroyProgress;
}): Promise<DestroyResult> {
  const { cwd } = opts;
  const config = loadConfig(cwd);
  const state = loadState(cwd);
  assertDestroyableState(state);

  const mode = state.mode ?? "static";
  const project = config?.name ?? cwd.split("/").pop() ?? "app";
  const progress = opts.onProgress ?? (() => {});
  const deleted: string[] = [];

  progress("Resolving AWS credentials…");
  const aws = await createAwsClients({
    region: state.region ?? config?.region,
    profile: opts.profile,
  });
  assertStateAccount(state, aws.accountId);
  progress(`AWS account ${aws.accountId}`);

  const targets = planDestroyTargets(state, project);
  progress("Checking live inventory (before)…");
  const before = await checkTargetsLive(aws, targets);
  const presentBefore = remainingLive(before).length;
  progress(
    `Found ${presentBefore} resource(s) present in AWS (${targets.length} planned)`,
  );

  await runTeardown({ aws, state, project, mode, progress, deleted });

  progress("Verifying inventory (after)…");
  // Confirm PRESENT results a few times — S3 HeadBucket can return stale
  // 200s right after DeleteBucket and falsely fail the clean verify.
  const after = await checkTargetsLive(aws, targets, {
    confirmPresentRetries: 3,
  });
  const remaining = remainingLive(after);
  const verifiedClean = remaining.length === 0;

  if (!verifiedClean) {
    progress(
      `Verification FAILED — ${remaining.length} resource(s) still present`,
    );
    return {
      mode,
      bucket: state.bucket,
      distributionId: state.distributionId,
      deleted,
      before,
      after,
      verifiedClean: false,
      remaining,
      accountId: aws.accountId,
    };
  }

  progress("Verified clean — nothing left to bill for this stack");

  const projectId = state.projectId ?? getProjectByPath(cwd)?.id;
  if (projectId) archiveProject(projectId);
  if (existsSync(statePath(cwd))) unlinkSync(statePath(cwd));

  return {
    archivedProjectId: projectId,
    mode,
    bucket: state.bucket,
    distributionId: state.distributionId,
    deleted,
    before,
    after,
    verifiedClean: true,
    remaining: [],
    accountId: aws.accountId,
  };
}

export async function runTeardown(opts: {
  aws: AwsClients;
  state: AftState;
  project: string;
  mode: "static" | "ssr";
  progress: DestroyProgress;
  deleted: string[];
}) {
  const { aws, state, project, mode, progress, deleted } = opts;

  if (state.distributionId) {
    const distId = state.distributionId;
    progress(`Preparing CloudFront ${distId} for deletion…`);
    try {
      await prepareDistributionForDeletion(aws.cloudfront, distId);
      progress("Waiting for CloudFront to deploy (disabled)…");
      await waitDistributionDeployed(aws.cloudfront, distId);
      progress(`Deleting CloudFront ${distId}…`);
      await deleteDistribution(aws.cloudfront, distId);
      deleted.push(`cloudfront:${distId}`);
      progress(`Deleted CloudFront ${distId}`);
    } catch (err) {
      if (awsErrorMatches(err, /NoSuchDistribution|404/i)) {
        progress(`CloudFront ${distId} already gone`);
      } else {
        throw err;
      }
    }
  }

  const fnNames = [
    ...(state.cloudFrontFunctionNames ?? []),
    ...aftCloudFrontFunctionNames(project),
  ];
  for (const name of [...new Set(fnNames)]) {
    progress(`Deleting CloudFront Function ${name}…`);
    try {
      const ok = await deleteCloudFrontFunctionByName(aws.cloudfront, name);
      if (ok) {
        deleted.push(`cf-function:${name}`);
        progress(`Deleted CloudFront Function ${name}`);
      } else {
        progress(`CloudFront Function ${name} not found (ok)`);
      }
    } catch (err) {
      progress(
        `CloudFront Function ${name}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const oacNames = [
    ...(state.oacName ? [state.oacName] : []),
    ...(state.lambdaOacName ? [state.lambdaOacName] : []),
    ...aftOacNames(project),
  ];
  if (state.oacId) {
    progress(`Deleting OAC ${state.oacId}…`);
    try {
      if (await deleteOriginAccessControlById(aws.cloudfront, state.oacId)) {
        deleted.push(`oac:${state.oacId}`);
        progress(`Deleted OAC ${state.oacId}`);
      }
    } catch (err) {
      progress(err instanceof Error ? err.message : String(err));
    }
  }
  if (state.lambdaOacId) {
    progress(`Deleting Lambda OAC ${state.lambdaOacId}…`);
    try {
      if (
        await deleteOriginAccessControlById(aws.cloudfront, state.lambdaOacId)
      ) {
        deleted.push(`oac:${state.lambdaOacId}`);
        progress(`Deleted Lambda OAC ${state.lambdaOacId}`);
      }
    } catch (err) {
      progress(err instanceof Error ? err.message : String(err));
    }
  }
  for (const name of [...new Set(oacNames)]) {
    progress(`Deleting OAC ${name}…`);
    try {
      const ok = await deleteOriginAccessControlByName(aws.cloudfront, name);
      if (ok) {
        deleted.push(`oac:${name}`);
        progress(`Deleted OAC ${name}`);
      } else {
        progress(`OAC ${name} not found (ok)`);
      }
    } catch (err) {
      progress(`OAC ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (mode === "ssr") {
    const fns = [
      state.serverFunctionName,
      state.imageFunctionName,
      state.revalidationFunctionName,
    ].filter(Boolean) as string[];

    for (const name of fns) {
      progress(`Deleting Lambda ${name}…`);
      try {
        await aws.lambda.send(new DeleteFunctionCommand({ FunctionName: name }));
        deleted.push(`lambda:${name}`);
        progress(`Deleted Lambda ${name}`);
      } catch (err) {
        progress(
          `Lambda ${name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const logGroup = `/aws/lambda/${name}`;
      progress(`Deleting log group ${logGroup}…`);
      try {
        await aws.logs.send(
          new DeleteLogGroupCommand({ logGroupName: logGroup }),
        );
        deleted.push(`logs:${logGroup}`);
        progress(`Deleted log group ${logGroup}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (awsErrorMatches(err, /ResourceNotFoundException|NotFound|404/i)) {
          progress(`Log group ${logGroup} already gone`);
        } else {
          progress(`Log group ${logGroup}: ${msg}`);
        }
      }
    }

    if (state.cacheTableName) {
      const tableName = state.cacheTableName;
      progress(`Deleting DynamoDB ${tableName}…`);
      try {
        await aws.dynamodb.send(
          new DeleteTableCommand({ TableName: tableName }),
        );
        deleted.push(`dynamodb:${tableName}`);
        progress(`Waiting for table ${tableName} to finish deleting…`);
        await waitTableGone(aws.dynamodb, tableName, { onWait: progress });
        progress(`Deleted table ${tableName}`);
      } catch (err) {
        if (awsErrorMatches(err, /ResourceNotFoundException|NotFound/i)) {
          progress(`Table ${tableName} already gone`);
        } else {
          progress(err instanceof Error ? err.message : String(err));
        }
      }
    }

    if (state.revalidationQueueUrl) {
      progress("Deleting SQS revalidation queue…");
      try {
        await aws.sqs.send(
          new DeleteQueueCommand({ QueueUrl: state.revalidationQueueUrl }),
        );
        deleted.push(`sqs:${state.revalidationQueueUrl}`);
        progress("Deleted SQS queue");
      } catch (err) {
        progress(err instanceof Error ? err.message : String(err));
      }
    }

    const roleName =
      state.lambdaRoleName ??
      `aft-${aftResourceSlug(project)}-lambda`.slice(0, 64);
    progress(`Deleting IAM role ${roleName}…`);
    try {
      await aws.iam.send(
        new DeleteRolePolicyCommand({
          RoleName: roleName,
          PolicyName: "aft-opennext",
        }),
      );
      await aws.iam.send(
        new DetachRolePolicyCommand({
          RoleName: roleName,
          PolicyArn:
            "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole",
        }),
      );
      await aws.iam.send(new DeleteRoleCommand({ RoleName: roleName }));
      deleted.push(`iam:${roleName}`);
      progress(`Deleted IAM role ${roleName}`);
    } catch (err) {
      progress(err instanceof Error ? err.message : String(err));
    }
  }

  if (state.bucket) {
    progress(`Deleting S3 bucket ${state.bucket}…`);
    try {
      await deleteBucket(aws.s3, state.bucket);
      deleted.push(`s3:${state.bucket}`);
      progress(`Deleted bucket ${state.bucket}`);
    } catch (err) {
      if (awsErrorMatches(err, /NoSuchBucket|404|NotFound/i)) {
        progress(`Bucket ${state.bucket} already gone`);
      } else {
        throw err;
      }
    }
  }
}
