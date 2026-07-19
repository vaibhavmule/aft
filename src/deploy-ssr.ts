/**
 * aft — Next.js SSR deploy path (OpenNext → S3 + Lambda + CloudFront)
 *
 * Builds with @opennextjs/aws, uploads assets/cache, deploys server + image
 * + revalidation Lambdas, and fronts them with CloudFront.
 */
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync } from "node:fs";
import ora from "ora";
import pc from "picocolors";
import type { AwsClients } from "./aws.js";
import type { AftConfig, AftState } from "./config.js";
import { saveState } from "./config.js";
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
}) {
  const { cwd, project, aws } = opts;

  let openNext;
  if (opts.skipBuild) {
    const spinner = ora("Using existing .open-next output…").start();
    try {
      openNext = resolveOpenNextOutput(cwd);
      spinner.succeed("Found .open-next output");
    } catch (err) {
      spinner.fail("OpenNext output missing");
      throw err;
    }
  } else {
    const buildSpinner = ora("Building with OpenNext…").start();
    try {
      openNext = await runOpenNextBuild(cwd, (line) => {
        buildSpinner.text = line.slice(0, 80);
      });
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
  const roleName = `aft-${project}-lambda`
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .slice(0, 64);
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

  // If a previous deploy was static-only, force a new SSR distribution.
  const existingDistId =
    opts.state?.mode === "ssr" ? opts.state.distributionId : undefined;

  const bucketSpinner = ora("Ensuring S3 bucket…").start();
  const createdBucket = await ensureBucket(aws.s3, bucket, aws.region);
  bucketSpinner.succeed(
    createdBucket ? `Created bucket ${bucket}` : `Using bucket ${bucket}`,
  );

  const tableSpinner = ora("Ensuring DynamoDB revalidation table…").start();
  const table = await ensureRevalidationTable(aws.dynamodb, tableName);
  tableSpinner.succeed(
    table.created ? `Created table ${tableName}` : `Using table ${tableName}`,
  );

  const queueSpinner = ora("Ensuring SQS revalidation queue…").start();
  const queue = await ensureRevalidationQueue(aws.sqs, queueName);
  queueSpinner.succeed(
    queue.created ? `Created queue ${queueName}` : `Using queue ${queueName}`,
  );

  const roleSpinner = ora("Ensuring IAM role for Lambdas…").start();
  const roleArn = await ensureLambdaRole(aws.iam, {
    roleName,
    bucket,
    tableName,
    queueArn: queue.arn,
    region: aws.region,
    accountId: aws.accountId,
  });
  roleSpinner.succeed(`IAM role ready`);

  const zipRoot = join(tmpdir(), `aft-${project}-lambda`);
  mkdirSync(zipRoot, { recursive: true });

  const serverEnv: Record<string, string> = {
    CACHE_BUCKET_NAME: bucket,
    CACHE_BUCKET_KEY_PREFIX: CACHE_PREFIX,
    CACHE_BUCKET_REGION: aws.region,
    REVALIDATION_QUEUE_URL: queue.url,
    REVALIDATION_QUEUE_REGION: aws.region,
    CACHE_DYNAMO_TABLE: tableName,
  };

  const serverSpinner = ora("Deploying server Lambda…").start();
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

  let imageUrl: string | undefined;
  let imageFnName: string | undefined;
  if (openNext.imageDir) {
    const imageSpinner = ora("Deploying image optimization Lambda…").start();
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
  }

  if (openNext.revalidationDir) {
    const revSpinner = ora("Deploying revalidation Lambda…").start();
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
  }

  const cfSpinner = ora(
    existingDistId
      ? "Updating CloudFront distribution…"
      : "Creating CloudFront distribution (first deploy can take a few minutes)…",
  ).start();

  const dist = await ensureSsrDistribution(aws.cloudfront, {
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

  const lockSpinner = ora(
    "Locking Function URLs to CloudFront (IAM + OAC)…",
  ).start();
  await grantCloudFrontFunctionUrlAccess(aws.lambda, serverFn.name, dist.arn);
  if (imageFnName) {
    await grantCloudFrontFunctionUrlAccess(aws.lambda, imageFnName, dist.arn);
  }
  lockSpinner.succeed("Function URLs restricted to CloudFront");

  const policySpinner = ora(
    "Updating bucket policy for CloudFront OAC…",
  ).start();
  await putBucketPolicyForOac(aws.s3, bucket, dist.arn);
  policySpinner.succeed("Bucket policy updated");

  const assetsSpinner = ora("Uploading static assets…").start();
  const { uploaded: assetsUploaded } = await syncDirectory(
    aws.s3,
    bucket,
    openNext.assetsDir,
    (msg) => {
      assetsSpinner.text = msg;
    },
    { openNextAssets: true },
  );
  assetsSpinner.succeed(`Uploaded ${assetsUploaded} assets`);

  if (openNext.cacheDir) {
    const cacheSpinner = ora("Uploading ISR cache…").start();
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
    const inv = ora("Invalidating CloudFront cache…").start();
    await invalidateDistribution(aws.cloudfront, dist.id);
    inv.succeed("Invalidation submitted");
  }

  saveState(
    {
      projectId: opts.state?.projectId,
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
      // Kept in local state for destroy / ops — not printed in success output
      serverFunctionUrl: serverUrl,
      imageFunctionUrl: imageUrl,
    },
    cwd,
  );

  const url = `https://${dist.domainName}`;
  console.log();
  console.log(pc.green("Deployed Next.js SSR to your AWS account."));
  console.log(`  ${pc.bold(pc.cyan(url))}`);
  console.log(
    pc.dim(
      "  Function URLs are private (AWS_IAM + CloudFront OAC). Use the CloudFront URL only.",
    ),
  );
  if (dist.created) {
    console.log(
      pc.dim(
        "  (New distributions can take 5–15 minutes to become fully available.)",
      ),
    );
  }
  console.log(
    pc.dim(
      "  Stack: OpenNext → S3 assets + Lambda (server/image/revalidate) + CloudFront",
    ),
  );
}
