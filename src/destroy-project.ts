/**
 * aft — shared stack teardown (CLI + workset UI)
 *
 * Tears down CloudFront, S3, and SSR Lambdas / Dynamo / SQS / IAM from
 * `.aft/state.json`, then archives the local workset project.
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
import { createAwsClients } from "./aws.js";
import { loadConfig, loadState, statePath, type AftState } from "./config.js";
import { archiveProject, getProjectByPath } from "./db.js";
import { deleteBucket } from "./s3.js";
import {
  deleteDistribution,
  disableDistribution,
  waitDistributionDeployed,
} from "./cloudfront.js";

export type DestroyProgress = (message: string) => void;

export type DestroyResult = {
  archivedProjectId?: string;
  mode: "static" | "ssr";
  bucket?: string;
  distributionId?: string;
};

export function assertDestroyableState(
  state: AftState | null,
): asserts state is AftState {
  if (!state?.bucket && !state?.distributionId) {
    throw new Error("Nothing to destroy — no .aft/state.json found.");
  }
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
  const progress = opts.onProgress ?? (() => {});

  progress("Resolving AWS credentials…");
  const aws = await createAwsClients({
    region: state.region ?? config?.region,
    profile: opts.profile,
  });
  progress(`AWS account ${aws.accountId}`);

  if (state.distributionId) {
    progress("Disabling CloudFront distribution…");
    await disableDistribution(aws.cloudfront, state.distributionId);
    progress("Waiting for CloudFront to deploy (disabled)…");
    await waitDistributionDeployed(aws.cloudfront, state.distributionId);
    progress("Deleting CloudFront distribution…");
    await deleteDistribution(aws.cloudfront, state.distributionId);
    progress(`Deleted CloudFront ${state.distributionId}`);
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
        progress(`Deleted Lambda ${name}`);
      } catch (err) {
        progress(
          `Lambda ${name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (state.cacheTableName) {
      progress(`Deleting DynamoDB ${state.cacheTableName}…`);
      try {
        await aws.dynamodb.send(
          new DeleteTableCommand({ TableName: state.cacheTableName }),
        );
        progress(`Deleted table ${state.cacheTableName}`);
      } catch (err) {
        progress(err instanceof Error ? err.message : String(err));
      }
    }

    if (state.revalidationQueueUrl) {
      progress("Deleting SQS revalidation queue…");
      try {
        await aws.sqs.send(
          new DeleteQueueCommand({ QueueUrl: state.revalidationQueueUrl }),
        );
        progress("Deleted SQS queue");
      } catch (err) {
        progress(err instanceof Error ? err.message : String(err));
      }
    }

    const project = config?.name ?? cwd.split("/").pop() ?? "app";
    const roleName =
      state.lambdaRoleName ??
      `aft-${project}-lambda`
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "-")
        .slice(0, 64);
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
      progress(`Deleted IAM role ${roleName}`);
    } catch (err) {
      progress(err instanceof Error ? err.message : String(err));
    }
  }

  if (state.bucket) {
    progress(`Deleting S3 bucket ${state.bucket}…`);
    await deleteBucket(aws.s3, state.bucket);
    progress(`Deleted bucket ${state.bucket}`);
  }

  const projectId = state.projectId ?? getProjectByPath(cwd)?.id;
  if (projectId) archiveProject(projectId);

  if (existsSync(statePath(cwd))) unlinkSync(statePath(cwd));

  return {
    archivedProjectId: projectId,
    mode,
    bucket: state.bucket,
    distributionId: state.distributionId,
  };
}
