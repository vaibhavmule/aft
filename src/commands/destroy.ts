/**
 * aft destroy — tear down static S3 + CloudFront for this project
 */
import { existsSync, unlinkSync } from "node:fs";
import ora from "ora";
import pc from "picocolors";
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

  console.log(pc.bold("aft destroy"));
  console.log(`  project    ${config?.name ?? cwd.split("/").pop()}`);
  console.log(`  bucket     ${state.bucket ?? "—"}`);
  console.log(`  cloudfront ${state.distributionId ?? "—"}`);
  console.log();

  if (!opts.yes) {
    console.log(
      pc.yellow(
        "This disables/deletes the CloudFront distribution and deletes the S3 bucket.",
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
  console.log(pc.green("Destroyed static hosting resources."));
  console.log(pc.dim("Project archived in local workset (aft ui)."));
}
