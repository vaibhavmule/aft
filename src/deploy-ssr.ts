/**
 * aft — Next.js SSR deploy path (OpenNext → S3 + Lambda + CloudFront)
 *
 * Builds with @opennextjs/aws, uploads assets/cache, deploys server + image
 * + revalidation Lambdas, and fronts them with CloudFront.
 */
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync } from "node:fs";
import { spin, aftNote, aftOutro } from "./term.js";
import pc from "picocolors";
import type { AwsClients } from "./aws.js";
import type { AftConfig, AftState } from "./config.js";
import { saveState } from "./config.js";
import { recordDeployment, upsertProject } from "./db.js";
import { Architecture } from "@aws-sdk/client-lambda";
import {
  bucketName,
  ensureBucket,
  putBucketPolicyForOac,
  syncDirectory,
} from "./s3.js";
import { invalidateDistribution } from "./cloudfront.js";
import { ensureSsrDistribution } from "./ssr-cloudfront.js";
import {
  cacheTableName,
  ensureRevalidationTable,
} from "./dynamodb.js";
import {
  ensureQueueEventSource,
  ensureRevalidationQueue,
  revalidationQueueName,
} from "./sqs.js";
import { ensureLambdaRole } from "./iam.js";
import {
  ensureFunctionFromDir,
  ensureFunctionUrl,
  functionUrlHostname,
  grantCloudFrontFunctionUrlAccess,
  safeFunctionName,
} from "./lambda.js";
import { runOpenNextBuild, resolveOpenNextOutput } from "./opennext.js";
import {
  buildDeploySummary,
  printDeploySummary,
  saveDeploySummary,
} from "./summary.js";
import { estimateStackCost } from "./cost.js";
import type { DeployEnv } from "./env.js";
import { mergeBuildEnv } from "./env.js";
import { formatDurationMs } from "./format.js";
import {
  aftCloudFrontFunctionNames,
  aftResourceSlug,
} from "./resource-names.js";
import {
  assertModeCompatible,
  checkpointState,
  destroyHintAfterPartialDeploy,
} from "./state-guards.js";

const CACHE_PREFIX = "_cache";

export async function deploySsr(opts: {
  cwd: string;
  project: string;
  config: AftConfig | null;
  aws: AwsClients;
  state: AftState | null;
  skipBuild?: boolean;
  dryRun?: boolean;
  invalidate?: boolean;
  deployEnv?: DeployEnv;
}) {
  const started = Date.now();
  const { cwd, project, aws } = opts;
  const deployEnv = opts.deployEnv ?? { vars: {}, sources: [], count: 0 };

  let openNext;
  if (opts.skipBuild) {
    const spinner = spin("Using existing .open-next output…");
    try {
      openNext = resolveOpenNextOutput(cwd);
      spinner.succeed("Found .open-next output");
    } catch (err) {
      spinner.fail("OpenNext output missing");
      throw err;
    }
  } else {
    const buildSpinner = spin("Building with OpenNext…");
    try {
      openNext = await runOpenNextBuild(
        cwd,
        (line) => {
          buildSpinner.text = line.slice(0, 80);
        },
        mergeBuildEnv(deployEnv),
      );
      buildSpinner.succeed("OpenNext build complete");
    } catch (err) {
      buildSpinner.fail("OpenNext build failed");
      throw err;
    }
  }

  const bucket = opts.state?.bucket ?? bucketName(project, aws.accountId);
  const tableName =
    opts.state?.cacheTableName ?? cacheTableName(project, aws.accountId);
  const queueName = revalidationQueueName(project);
  const roleName =
    opts.state?.lambdaRoleName ??
    `aft-${aftResourceSlug(project)}-lambda`.slice(0, 64);
  const serverName =
    opts.state?.serverFunctionName ?? safeFunctionName(project, "server");
  const imageName =
    opts.state?.imageFunctionName ?? safeFunctionName(project, "image");
  const revalidateName =
    opts.state?.revalidationFunctionName ??
    safeFunctionName(project, "revalidate");

  console.log(`  project  ${project}`);
  console.log(`  mode     ${pc.bold("ssr (OpenNext)")}`);
  console.log(`  bucket   ${bucket}`);
  console.log(`  server   ${serverName}`);

  if (opts.dryRun) {
    console.log(pc.yellow("\nDry run — no changes made."));
    console.log(pc.dim(`  assets      ${openNext.assetsDir}`));
    console.log(pc.dim(`  server      ${openNext.serverDir}`));
    if (openNext.imageDir) console.log(pc.dim(`  image       ${openNext.imageDir}`));
    if (openNext.cacheDir) console.log(pc.dim(`  cache       ${openNext.cacheDir}`));
    return;
  }

  assertModeCompatible(opts.state, "ssr");

  // If a previous deploy was static-only, force a new SSR distribution.
  const existingDistId =
    opts.state?.mode === "ssr" ? opts.state.distributionId : undefined;

  let checkpointed = false;
  try {
  const bucketSpinner = spin("Ensuring S3 bucket…");
  const createdBucket = await ensureBucket(aws.s3, bucket, aws.region);
  checkpointState(
    {
      bucket,
      region: aws.region,
      accountId: aws.accountId,
      mode: "ssr",
      projectId: opts.state?.projectId,
      cacheTableName: tableName,
      lambdaRoleName: roleName,
      serverFunctionName: serverName,
      imageFunctionName: imageName,
      revalidationFunctionName: revalidateName,
    },
    cwd,
  );
  checkpointed = true;
  bucketSpinner.succeed(
    createdBucket ? `Created bucket ${bucket}` : `Using bucket ${bucket}`,
  );

  const tableSpinner = spin("Ensuring DynamoDB revalidation table…");
  const table = await ensureRevalidationTable(aws.dynamodb, tableName);
  checkpointState(
    {
      bucket,
      region: aws.region,
      accountId: aws.accountId,
      mode: "ssr",
      cacheTableName: tableName,
    },
    cwd,
  );
  tableSpinner.succeed(
    table.created ? `Created table ${tableName}` : `Using table ${tableName}`,
  );

  const queueSpinner = spin("Ensuring SQS revalidation queue…");
  const queue = await ensureRevalidationQueue(aws.sqs, queueName);
  checkpointState(
    {
      bucket,
      region: aws.region,
      accountId: aws.accountId,
      mode: "ssr",
      cacheTableName: tableName,
      revalidationQueueUrl: queue.url,
      lambdaRoleName: roleName,
    },
    cwd,
  );
  queueSpinner.succeed(
    queue.created ? `Created queue ${queueName}` : `Using queue ${queueName}`,
  );

  const roleSpinner = spin("Ensuring IAM role for Lambdas…");
  const roleArn = await ensureLambdaRole(aws.iam, {
    roleName,
    bucket,
    tableName,
    queueArn: queue.arn,
    region: aws.region,
    accountId: aws.accountId,
  });
  checkpointState(
    {
      bucket,
      region: aws.region,
      accountId: aws.accountId,
      mode: "ssr",
      lambdaRoleName: roleName,
      cacheTableName: tableName,
      revalidationQueueUrl: queue.url,
    },
    cwd,
  );
  roleSpinner.succeed(`IAM role ready`);

  const zipRoot = join(tmpdir(), `aft-${project}-lambda`);
  mkdirSync(zipRoot, { recursive: true });

  const serverEnv: Record<string, string> = {
    ...deployEnv.vars,
    CACHE_BUCKET_NAME: bucket,
    CACHE_BUCKET_KEY_PREFIX: CACHE_PREFIX,
    CACHE_BUCKET_REGION: aws.region,
    REVALIDATION_QUEUE_URL: queue.url,
    REVALIDATION_QUEUE_REGION: aws.region,
    CACHE_DYNAMO_TABLE: tableName,
  };

  const serverSpinner = spin("Deploying server Lambda…");
  const serverFn = await ensureFunctionFromDir(aws.lambda, aws.s3, {
    name: serverName,
    sourceDir: openNext.serverDir,
    roleArn,
    bucket,
    s3Key: `_aft/lambda/${project}/server.zip`,
    zipPath: join(zipRoot, "server.zip"),
    memorySize: 1024,
    timeout: 30,
    environment: serverEnv,
    description: `aft OpenNext server for ${project}`,
  });
  const serverUrl = await ensureFunctionUrl(aws.lambda, serverFn.name);
  serverSpinner.succeed(
    `${serverFn.created ? "Created" : "Updated"} server Lambda`,
  );
  checkpointState(
    {
      bucket,
      region: aws.region,
      accountId: aws.accountId,
      mode: "ssr",
      serverFunctionName: serverFn.name,
      serverFunctionUrl: serverUrl,
      cacheTableName: tableName,
      revalidationQueueUrl: queue.url,
      lambdaRoleName: roleName,
    },
    cwd,
  );

  let imageUrl: string | undefined;
  let imageFnName: string | undefined;
  if (openNext.imageDir) {
    const imageSpinner = spin("Deploying image optimization Lambda…");
    const imageFn = await ensureFunctionFromDir(aws.lambda, aws.s3, {
      name: imageName,
      sourceDir: openNext.imageDir,
      roleArn,
      bucket,
      s3Key: `_aft/lambda/${project}/image.zip`,
      zipPath: join(zipRoot, "image.zip"),
      memorySize: 1536,
      timeout: 30,
      architectures: [Architecture.arm64],
      environment: {
        BUCKET_NAME: bucket,
        BUCKET_KEY_PREFIX: "",
        BUCKET_REGION: aws.region,
      },
      description: `aft OpenNext image optimization for ${project}`,
    });
    imageUrl = await ensureFunctionUrl(aws.lambda, imageFn.name);
    imageFnName = imageFn.name;
    imageSpinner.succeed(
      `${imageFn.created ? "Created" : "Updated"} image Lambda`,
    );
    checkpointState(
      {
        bucket,
        region: aws.region,
        accountId: aws.accountId,
        mode: "ssr",
        imageFunctionName: imageFnName,
        imageFunctionUrl: imageUrl,
        serverFunctionName: serverFn.name,
        serverFunctionUrl: serverUrl,
      },
      cwd,
    );
  }

  if (openNext.revalidationDir) {
    const revSpinner = spin("Deploying revalidation Lambda…");
    const revFn = await ensureFunctionFromDir(aws.lambda, aws.s3, {
      name: revalidateName,
      sourceDir: openNext.revalidationDir,
      roleArn,
      bucket,
      s3Key: `_aft/lambda/${project}/revalidate.zip`,
      zipPath: join(zipRoot, "revalidate.zip"),
      memorySize: 256,
      timeout: 30,
      environment: {},
      description: `aft OpenNext revalidation for ${project}`,
    });
    await ensureQueueEventSource(aws.lambda, {
      functionName: revFn.name,
      queueArn: queue.arn,
    });
    revSpinner.succeed(
      `${revFn.created ? "Created" : "Updated"} revalidation Lambda`,
    );
    checkpointState(
      {
        bucket,
        region: aws.region,
        accountId: aws.accountId,
        mode: "ssr",
        revalidationFunctionName: revalidateName,
        serverFunctionName: serverFn.name,
        imageFunctionName: imageFnName,
      },
      cwd,
    );
  }

  const cfSpinner = spin(
    existingDistId
      ? "Updating CloudFront distribution…"
      : "Creating CloudFront distribution (first deploy can take a few minutes)…",
  );

  let dist;
  try {
    dist = await ensureSsrDistribution(aws.cloudfront, {
      bucket,
      region: aws.region,
      project,
      serverFunctionHostname: functionUrlHostname(serverUrl),
      imageFunctionHostname: imageUrl
        ? functionUrlHostname(imageUrl)
        : undefined,
      publicBehaviors: openNext.publicBehaviors,
      existingId: existingDistId,
    });
    cfSpinner.succeed(
      dist.created
        ? `Created CloudFront ${dist.id}`
        : `Updated CloudFront ${dist.id}`,
    );
    checkpointState(
      {
        bucket,
        region: aws.region,
        accountId: aws.accountId,
        mode: "ssr",
        distributionId: dist.id,
        domainName: dist.domainName,
        oacId: dist.oacId,
        oacName: dist.oacName,
        lambdaOacId: dist.lambdaOacId,
        lambdaOacName: dist.lambdaOacName,
        serverFunctionName: serverFn.name,
        imageFunctionName: imageFnName,
        revalidationFunctionName: openNext.revalidationDir
          ? revalidateName
          : undefined,
        cacheTableName: tableName,
        revalidationQueueUrl: queue.url,
        lambdaRoleName: roleName,
      },
      cwd,
    );
  } catch (err) {
    cfSpinner.fail("CloudFront setup failed");
    throw err;
  }

  const lockSpinner = spin(
    "Locking Function URLs to CloudFront (IAM + OAC)…",
  );
  await grantCloudFrontFunctionUrlAccess(aws.lambda, serverFn.name, dist.arn);
  if (imageFnName) {
    await grantCloudFrontFunctionUrlAccess(aws.lambda, imageFnName, dist.arn);
  }
  lockSpinner.succeed("Function URLs restricted to CloudFront");

  const policySpinner = spin(
    "Updating bucket policy for CloudFront OAC…",
  );
  await putBucketPolicyForOac(aws.s3, bucket, dist.arn);
  policySpinner.succeed("Bucket policy updated");

  const assetsSpinner = spin("Uploading static assets…");
  const assetsSync = await syncDirectory(
    aws.s3,
    bucket,
    openNext.assetsDir,
    (msg) => {
      assetsSpinner.text = msg;
    },
    { openNextAssets: true },
  );
  const { uploaded: assetsUploaded, bytes: assetBytes } = assetsSync;
  assetsSpinner.succeed(`Uploaded ${assetsUploaded} assets`);

  if (openNext.cacheDir) {
    const cacheSpinner = spin("Uploading ISR cache…");
    const { uploaded: cacheUploaded } = await syncDirectory(
      aws.s3,
      bucket,
      openNext.cacheDir,
      (msg) => {
        cacheSpinner.text = msg;
      },
      { keyPrefix: CACHE_PREFIX, noCacheControl: true },
    );
    cacheSpinner.succeed(`Uploaded ${cacheUploaded} cache files`);
  }

  if (opts.invalidate !== false && dist.id) {
    const inv = spin("Invalidating CloudFront cache…");
    await invalidateDistribution(aws.cloudfront, dist.id);
    inv.succeed("Invalidation submitted");
  }

  const url = `https://${dist.domainName}`;
  const projectRow = upsertProject({
    id: opts.state?.projectId,
    name: project,
    path: cwd,
    region: aws.region,
    framework: "next-ssr",
    bucket,
    distributionId: dist.id,
    domain: dist.domainName,
  });
  const cost = estimateStackCost("ssr", assetBytes);

  const functions = [
    {
      name: serverFn.name,
      role: "Server",
      runtime: "nodejs20.x",
      memoryMb: 1024,
      timeoutSec: 30,
    },
  ];
  if (imageFnName) {
    functions.push({
      name: imageFnName,
      role: "Image",
      runtime: "nodejs20.x",
      memoryMb: 1536,
      timeoutSec: 30,
    });
  }
  if (openNext.revalidationDir) {
    functions.push({
      name: revalidateName,
      role: "Revalidate",
      runtime: "nodejs20.x",
      memoryMb: 256,
      timeoutSec: 30,
    });
  }

  const summary = buildDeploySummary({
    framework: "Next.js (OpenNext)",
    mode: "ssr",
    assetsDir: openNext.assetsDir,
    functions,
    isr: [
      { kind: "DynamoDB", id: tableName },
      {
        kind: "SQS",
        id: queue.url.split("/").pop() ?? queue.url,
      },
    ],
    envVarCount: deployEnv.count,
  });
  saveDeploySummary(summary, cwd);

  const durationMs = Date.now() - started;
  const deployment = recordDeployment({
    projectId: projectRow.id,
    status: "success",
    url,
    bytesUploaded: assetBytes,
    durationMs,
    estimatedCostUsd: cost.totalUsd,
    summary,
  });

  saveState(
    {
      projectId: projectRow.id,
      accountId: aws.accountId,
      bucket,
      region: aws.region,
      distributionId: dist.id,
      domainName: dist.domainName,
      lastDeployAt: new Date().toISOString(),
      mode: "ssr",
      serverFunctionName: serverFn.name,
      imageFunctionName: imageFnName,
      revalidationFunctionName: openNext.revalidationDir
        ? revalidateName
        : undefined,
      revalidationQueueUrl: queue.url,
      cacheTableName: tableName,
      serverFunctionUrl: serverUrl,
      imageFunctionUrl: imageUrl,
      lambdaRoleName: roleName,
      oacId: dist.oacId,
      oacName: dist.oacName,
      lambdaOacId: dist.lambdaOacId,
      lambdaOacName: dist.lambdaOacName,
      cloudFrontFunctionNames: [
        ...new Set([
          ...aftCloudFrontFunctionNames(project),
          ...dist.cloudFrontFunctionNames,
        ]),
      ],
    },
    cwd,
  );

  printDeploySummary(summary);

  aftNote(
    [
      pc.bold(pc.cyan(url)),
      `took        ${formatDurationMs(durationMs)}`,
      cost.label,
      `project ${projectRow.id}  ·  deploy ${deployment.id}`,
      "Function URLs are private — use the CloudFront URL only.",
      dist.created
        ? "New CDN can take 5–15 minutes worldwide."
        : "",
      "Workset: aft ui",
    ]
      .filter(Boolean)
      .join("\n"),
    "Live",
  );
  aftOutro("Deployed Next.js SSR to your AWS account");
  } catch (err) {
    if (checkpointed) {
      aftNote(destroyHintAfterPartialDeploy(), "Cleanup");
    }
    throw err;
  }
}
