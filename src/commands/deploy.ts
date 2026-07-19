import { existsSync } from "node:fs";
import { join } from "node:path";
import ora from "ora";
import pc from "picocolors";
import { createAwsClients } from "../aws.js";
import { runBuild } from "../build.js";
import { estimateMonthlyCost, formatBytes } from "../cost.js";
import {
  loadConfig,
  loadState,
  resolveDeployDir,
  saveState,
} from "../config.js";
import { detectProject } from "../detect.js";
import { deploySsr } from "../deploy-ssr.js";
import { recordDeployment, upsertProject } from "../db.js";
import {
  bucketName,
  ensureBucket,
  putBucketPolicyForOac,
  syncDirectory,
} from "../s3.js";
import {
  ensureDistribution,
  invalidateDistribution,
} from "../cloudfront.js";

/**
 * Main path: detect → (optional) build → S3 + CloudFront in the caller's AWS account.
 * Next.js SSR uses OpenNext → Lambda (see deploy-ssr.ts).
 * Credentials come from the AWS CLI config — see src/aws.ts.
 * Successful deploys are indexed in the local SQLite workset (~/.aft/aft.sqlite).
 */
export async function deployCommand(opts: {
  dir?: string;
  profile?: string;
  region?: string;
  invalidate?: boolean;
  dryRun?: boolean;
  build?: boolean;
  skipBuild?: boolean;
}) {
  const started = Date.now();
  const cwd = process.cwd();
  const config = loadConfig(cwd);
  const detected = detectProject(cwd);

  console.log(`  framework  ${pc.bold(detected.label)}`);
  if (detected.note) {
    console.log(pc.dim(`  ${detected.note}`));
  }

  const isSsr =
    detected.framework === "next-ssr" || config?.framework === "next-ssr";

  if (!detected.staticDeployable && !isSsr && !opts.dir && !config?.dir) {
    console.error();
    console.error(pc.red("Cannot deploy this app yet."));
    console.error(pc.dim(detected.note ?? ""));
    console.error(
      pc.dim(
        "Supported today: static HTML, React/Vite/Vue SPA, Next.js static export, Next.js SSR (OpenNext), CRA/Rsbuild.",
      ),
    );
    process.exit(1);
  }

  const project = config?.name ?? cwd.split("/").pop() ?? "app";
  const spinner = ora("Resolving AWS credentials (same as AWS CLI)…").start();

  let aws;
  try {
    aws = await createAwsClients({
      region: opts.region ?? config?.region,
      profile: opts.profile,
    });
  } catch (err) {
    spinner.fail("AWS credentials not available");
    console.error(pc.red(err instanceof Error ? err.message : String(err)));
    console.error();
    console.error("aft uses your existing AWS config — same as the AWS CLI:");
    console.error(`  ${pc.cyan("aws configure")}`);
    console.error(`  ${pc.cyan("aws sso login --profile my-profile")}`);
    console.error(`  ${pc.cyan("aft deploy --profile my-profile")}`);
    process.exit(1);
  }

  spinner.succeed(
    `AWS account ${pc.bold(aws.accountId)} · region ${pc.bold(aws.region)}` +
      (aws.profile ? ` · profile ${pc.bold(aws.profile)}` : ""),
  );

  if (isSsr) {
    try {
      await deploySsr({
        cwd,
        project,
        config,
        aws,
        state: loadState(cwd),
        skipBuild: opts.skipBuild === true,
        dryRun: opts.dryRun,
        invalidate: opts.invalidate,
      });
    } catch (err) {
      console.error(pc.red(err instanceof Error ? err.message : String(err)));
      process.exit(1);
    }
    return;
  }

  const shouldBuild =
    opts.skipBuild === true
      ? false
      : opts.build === true
        ? true
        : config?.build !== false && Boolean(detected.buildScript);

  if (shouldBuild && detected.buildScript) {
    const buildSpinner = ora(
      `Building (${detected.buildScript})…`,
    ).start();
    try {
      await runBuild(cwd, detected.buildScript, (line) => {
        buildSpinner.text = line.slice(0, 80);
      });
      buildSpinner.succeed("Build complete");
    } catch (err) {
      buildSpinner.fail("Build failed");
      console.error(pc.red(err instanceof Error ? err.message : String(err)));
      process.exit(1);
    }
  }

  const dir = resolveDeployDir(config, opts.dir, cwd);
  const absDir = join(cwd, dir);

  if (!existsSync(absDir)) {
    console.error(pc.red(`Deploy directory not found: ${dir}`));
    console.error(
      pc.dim(
        "Build your app first, or pass --dir. Example: aft deploy --dir build",
      ),
    );
    process.exit(1);
  }

  if (!existsSync(join(absDir, "index.html"))) {
    console.error(pc.red(`No index.html in ${dir}/`));
    console.error(
      pc.dim(
        "Run your build so the output folder is complete, or pass --dir to the right folder.",
      ),
    );
    process.exit(1);
  }

  const region = aws.region;
  const state = loadState(cwd);
  const bucket = state?.bucket ?? bucketName(project, aws.accountId);

  console.log(`  project  ${project}`);
  console.log(`  dir      ${dir}/`);
  console.log(`  bucket   ${bucket}`);

  if (opts.dryRun) {
    console.log(pc.yellow("\nDry run — no changes made."));
    return;
  }

  const bucketSpinner = ora("Ensuring S3 bucket…").start();
  const createdBucket = await ensureBucket(aws.s3, bucket, region);
  bucketSpinner.succeed(
    createdBucket ? `Created bucket ${bucket}` : `Using bucket ${bucket}`,
  );

  // Prefer a static distribution; if prior deploy was SSR, create a new static one.
  const existingId =
    state?.mode !== "ssr" ? state?.distributionId : undefined;

  const cfSpinner = ora(
    existingId
      ? "Using existing CloudFront distribution…"
      : "Creating CloudFront distribution (first deploy can take a few minutes)…",
  ).start();

  const dist = await ensureDistribution(aws.cloudfront, {
    bucket,
    region,
    project,
    spa: config?.spa !== false,
    existingId,
  });

  cfSpinner.succeed(
    dist.created
      ? `Created CloudFront ${dist.id}`
      : `Using CloudFront ${dist.id}`,
  );

  const policySpinner = ora(
    "Updating bucket policy for CloudFront OAC…",
  ).start();
  await putBucketPolicyForOac(aws.s3, bucket, dist.arn);
  policySpinner.succeed("Bucket policy updated");

  const uploadSpinner = ora("Uploading files…").start();
  const { uploaded, bytes } = await syncDirectory(
    aws.s3,
    bucket,
    absDir,
    (msg) => {
      uploadSpinner.text = msg;
    },
  );
  uploadSpinner.succeed(
    `Uploaded ${uploaded} files (${formatBytes(bytes)})`,
  );

  if (opts.invalidate !== false && dist.id) {
    const inv = ora("Invalidating CloudFront cache…").start();
    await invalidateDistribution(aws.cloudfront, dist.id);
    inv.succeed("Invalidation submitted");
  }

  const url = `https://${dist.domainName}`;
  const cost = estimateMonthlyCost(bytes);
  const durationMs = Date.now() - started;

  const projectRow = upsertProject({
    id: state?.projectId,
    name: project,
    path: cwd,
    region,
    framework: detected.framework,
    bucket,
    distributionId: dist.id,
    domain: dist.domainName,
  });

  const deployment = recordDeployment({
    projectId: projectRow.id,
    status: "success",
    url,
    bytesUploaded: bytes,
    durationMs,
    estimatedCostUsd: cost.totalUsd,
  });

  saveState(
    {
      projectId: projectRow.id,
      bucket,
      region,
      distributionId: dist.id,
      domainName: dist.domainName,
      lastDeployAt: new Date().toISOString(),
      mode: "static",
    },
    cwd,
  );

  console.log();
  console.log(pc.green("Deployed to your AWS account."));
  console.log(`  ${pc.bold(pc.cyan(url))}`);
  console.log(`  project   ${projectRow.id}`);
  console.log(`  deploy    ${deployment.id}`);
  console.log(`  ${pc.dim(cost.label)}`);
  if (dist.created) {
    console.log(
      pc.dim(
        "  (New distributions can take 5–15 minutes to become fully available.)",
      ),
    );
  }
  console.log(pc.dim("  Workset: aft ui"));
}
