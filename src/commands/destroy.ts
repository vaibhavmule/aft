/**
 * aft destroy — tear down S3 + CloudFront (+ SSR Lambdas / Dynamo / SQS)
 */
import { existsSync, unlinkSync } from "node:fs";
import ora from "ora";
import pc from "picocolors";
import { DeleteFunctionCommand } from "@aws-sdk/client-lambda";
import { DeleteTableCommand } from "@aws-sdk/client-dynamodb";
import { DeleteQueueCommand } from "@aws-sdk/client-sqs";
import {
  DeleteRoleCommand,
  DeleteRolePolicyCommand,
  DetachRolePolicyCommand,
} from "@aws-sdk/client-iam";
import { createAwsClients } from "../aws.js";
import { loadConfig, loadState, statePath } from "../config.js";
import { archiveProject, getProjectByPath } from "../db.js";
import { deleteBucket } from "../s3.js";
import {
  deleteDistribution,
  disableDistribution,
  waitDistributionDeployed,
} from "../cloudfront.js";

export async function destroyCommand(opts: {
  profile?: string;
  yes?: boolean;
}) {
  const cwd = process.cwd();
  const config = loadConfig(cwd);
  const state = loadState(cwd);

  if (!state?.bucket && !state?.distributionId) {
    console.error(pc.red("Nothing to destroy — no .aft/state.json found."));
    console.error(
      pc.dim("Run aft destroy from a project you deployed with aft."),
    );
    process.exit(1);
  }

  const mode = state.mode ?? "static";
  console.log(pc.bold("aft destroy"));
  console.log(`  project    ${config?.name ?? cwd.split("/").pop()}`);
  console.log(`  mode       ${mode}`);
  console.log(`  bucket     ${state.bucket ?? "—"}`);
  console.log(`  cloudfront ${state.distributionId ?? "—"}`);
  if (mode === "ssr" && state.serverFunctionName) {
    console.log(`  server     ${state.serverFunctionName}`);
  }
  console.log();

  if (!opts.yes) {
    console.log(
      pc.yellow(
        mode === "ssr"
          ? "This deletes CloudFront, S3, Lambdas, DynamoDB table, and SQS queue for this project."
          : "This disables/deletes the CloudFront distribution and deletes the S3 bucket.",
      ),
    );
    console.log(pc.dim("Re-run with --yes to confirm."));
    process.exit(1);
  }

  const spinner = ora("Resolving AWS credentials…").start();
  let aws;
  try {
    aws = await createAwsClients({
      region: state.region ?? config?.region,
      profile: opts.profile,
    });
    spinner.succeed(`AWS account ${aws.accountId}`);
  } catch (err) {
    spinner.fail("AWS credentials not available");
    console.error(pc.red(err instanceof Error ? err.message : String(err)));
    process.exit(1);
  }

  if (state.distributionId) {
    const dis = ora("Disabling CloudFront distribution…").start();
    try {
      await disableDistribution(aws.cloudfront, state.distributionId);
      dis.text = "Waiting for CloudFront to deploy (disabled)…";
      await waitDistributionDeployed(aws.cloudfront, state.distributionId);
      dis.text = "Deleting CloudFront distribution…";
      await deleteDistribution(aws.cloudfront, state.distributionId);
      dis.succeed(`Deleted CloudFront ${state.distributionId}`);
    } catch (err) {
      dis.fail("CloudFront teardown failed");
      console.error(pc.red(err instanceof Error ? err.message : String(err)));
      process.exit(1);
    }
  }

  if (mode === "ssr") {
    const fns = [
      state.serverFunctionName,
      state.imageFunctionName,
      state.revalidationFunctionName,
    ].filter(Boolean) as string[];

    for (const name of fns) {
      const s = ora(`Deleting Lambda ${name}…`).start();
      try {
        await aws.lambda.send(new DeleteFunctionCommand({ FunctionName: name }));
        s.succeed(`Deleted Lambda ${name}`);
      } catch (err) {
        s.warn(
          `Lambda ${name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (state.cacheTableName) {
      const t = ora(`Deleting DynamoDB ${state.cacheTableName}…`).start();
      try {
        await aws.dynamodb.send(
          new DeleteTableCommand({ TableName: state.cacheTableName }),
        );
        t.succeed(`Deleted table ${state.cacheTableName}`);
      } catch (err) {
        t.warn(err instanceof Error ? err.message : String(err));
      }
    }

    if (state.revalidationQueueUrl) {
      const q = ora("Deleting SQS revalidation queue…").start();
      try {
        await aws.sqs.send(
          new DeleteQueueCommand({ QueueUrl: state.revalidationQueueUrl }),
        );
        q.succeed("Deleted SQS queue");
      } catch (err) {
        q.warn(err instanceof Error ? err.message : String(err));
      }
    }

    const project = config?.name ?? cwd.split("/").pop() ?? "app";
    const roleName = `aft-${project}-lambda`
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, "-")
      .slice(0, 64);
    const r = ora(`Deleting IAM role ${roleName}…`).start();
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
      r.succeed(`Deleted IAM role ${roleName}`);
    } catch (err) {
      r.warn(err instanceof Error ? err.message : String(err));
    }
  }

  if (state.bucket) {
    const b = ora(`Deleting S3 bucket ${state.bucket}…`).start();
    try {
      await deleteBucket(aws.s3, state.bucket);
      b.succeed(`Deleted bucket ${state.bucket}`);
    } catch (err) {
      b.fail("S3 teardown failed");
      console.error(pc.red(err instanceof Error ? err.message : String(err)));
      process.exit(1);
    }
  }

  const projectId = state.projectId ?? getProjectByPath(cwd)?.id;
  if (projectId) archiveProject(projectId);

  if (existsSync(statePath(cwd))) unlinkSync(statePath(cwd));

  console.log();
  console.log(pc.green("Destroyed hosting resources."));
  console.log(pc.dim("Project archived in local workset (aft ui)."));
}
