import { existsSync } from "node:fs";
import { join } from "node:path";
import pc from "picocolors";
import { createAwsClients } from "../aws.js";
import { runBuild } from "../build.js";
import { estimateMonthlyCost, formatBytes } from "../cost.js";
import { buildDeploySummary, printDeploySummary, saveDeploySummary } from "../summary.js";
import {
  loadConfig,
  loadState,
  resolveDeployDir,
  saveState,
} from "../config.js";
import { detectProject } from "../detect.js";
import { deploySsr } from "../deploy-ssr.js";
import { recordDeployment, upsertProject } from "../db.js";
import { formatEnvLoaded, loadDeployEnv, mergeBuildEnv } from "../env.js";
import {
  bucketName,
  ensureBucket,
  putBucketPolicyForOac,
  syncDirectory,
  deleteBucket,
} from "../s3.js";
import {
  ensureDeployPreviewRouting,
  ensureDistribution,
  invalidateDistribution,
  setEnvironmentOriginPath,
} from "../cloudfront.js";
import { assertCloudFrontCreateAccess } from "../cloudfront-preflight.js";
import {
  deployS3Prefix,
  previewUrl,
} from "../deploy-urls.js";
import {
  DEFAULT_ENV,
  environmentUrl,
  isProductionEnv,
  normalizeEnv,
} from "../environments.js";
import { formatAwsResourcePlan } from "../aws-plan.js";
import { printFriendlyError } from "../errors.js";
import { formatDurationMs } from "../format.js";
import { newDeployId } from "../ids.js";
import {
  aftCloudFrontFunctionNames,
  aftEnvFunctionName,
  aftPreviewFunctionName,
} from "../resource-names.js";
import {
  assertModeCompatible,
  assertSsrAllowsEnv,
  checkpointState,
  destroyHintAfterPartialDeploy,
} from "../state-guards.js";
import {
  aftIntro,
  aftLog,
  aftNote,
  aftOutro,
  aftSpinner,
} from "../term.js";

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
  env?: string;
  provider?: string;
  accountId?: string;
  domain?: string;
}) {
  const started = Date.now();
  const cwd = process.cwd();
  const config = loadConfig(cwd);
  const detected = detectProject(cwd);
  let deployEnvName: string;
  try {
    deployEnvName = normalizeEnv(opts.env);
  } catch (err) {
    printFriendlyError(err, "Invalid --env");
    process.exit(1);
  }

  const providerRaw =
    opts.provider?.trim().toLowerCase() ||
    config?.provider ||
    "aws";
  if (providerRaw !== "aws" && providerRaw !== "cloudflare" && providerRaw !== "vercel") {
    printFriendlyError(
      new Error(`Unknown provider "${providerRaw}". Use aws, cloudflare, or vercel.`),
      "Invalid --provider",
    );
    process.exit(1);
  }
  const provider = providerRaw as "aws" | "cloudflare" | "vercel";

  const isSsr =
    detected.framework === "next-ssr" || config?.framework === "next-ssr";

  if (!detected.staticDeployable && !isSsr && !opts.dir && !config?.dir) {
    aftIntro("deploy");
    printFriendlyError(
      new Error(
        detected.note ??
          "Supported today: static HTML, React/Vite/Vue SPA, Next.js static export, Next.js SSR (OpenNext), CRA/Rsbuild.",
      ),
      "Cannot deploy this app yet",
    );
    process.exit(1);
  }

  if (isSsr) {
    try {
      assertSsrAllowsEnv(deployEnvName);
    } catch (err) {
      aftIntro("deploy");
      printFriendlyError(err, "SSR environments");
      process.exit(1);
    }
  }

  if ((provider === "cloudflare" || provider === "vercel") && isSsr) {
    aftIntro("deploy");
    printFriendlyError(
      new Error(
        `${provider === "cloudflare" ? "Cloudflare" : "Vercel"} provider is static-only for now. Use --provider aws for Next.js SSR.`,
      ),
      "Provider",
    );
    process.exit(1);
  }

  const project = config?.name ?? cwd.split("/").pop() ?? "app";
  aftIntro(
    project,
    `${detected.label}${isSsr ? " · SSR" : ""} · ${deployEnvName}${
      provider === "cloudflare" ? " · cloudflare" : provider === "vercel" ? " · vercel" : ""
    }`,
  );
  if (detected.note) {
    aftLog.message(pc.dim(detected.note));
  }

  const deployEnv = loadDeployEnv(cwd, config);
  const envNote = formatEnvLoaded(deployEnv);
  if (envNote) aftLog.message(pc.dim(envNote));

  const dir = resolveDeployDir(config, opts.dir, cwd);
  const absDir = join(cwd, dir);

  if (provider === "vercel") {
    const { deployVercelStatic } = await import(
      "../providers/vercel-deploy.js"
    );
    await deployVercelStatic({
      cwd,
      project,
      config,
      absDir,
      teamId: opts.accountId,
      dryRun: opts.dryRun === true,
    });
    return;
  }

  if (provider === "cloudflare") {
    const { deployCloudflareStatic } = await import(
      "../providers/cloudflare-deploy.js"
    );
    await deployCloudflareStatic({
      cwd,
      project,
      config,
      absDir,
      accountId: opts.accountId,
      customDomain: opts.domain,
      dryRun: opts.dryRun === true,
    });
    return;
  }

  const state = loadState(cwd);
  const regionHint = opts.region ?? config?.region ?? "us-east-1";
  const nextMode = isSsr ? "ssr" : "static";

  try {
    assertModeCompatible(state, nextMode);
  } catch (err) {
    printFriendlyError(err, "Mode conflict");
    process.exit(1);
  }

  // Offline dry-run: detect + plan only (no AWS login) — demos / CI friendly.
  if (opts.dryRun) {
    aftNote(
      [
        `mode     ${isSsr ? "ssr (OpenNext)" : "static"}`,
        `env      ${deployEnvName}${isProductionEnv(deployEnvName) ? " (/ )" : ` (/e/${deployEnvName}/)`}`,
        `upload   ${dir}/`,
        isSsr
          ? "urls     production only (SSR rollback TBD)"
          : "urls     unique /d/{depId}/ + env alias (rollback: aft rollback)",
        `region   ${regionHint}`,
        state?.bucket ? `bucket   ${state.bucket} (existing)` : "bucket   (will create)",
        state?.distributionId
          ? `cdn      ${state.distributionId} (existing)`
          : "cdn      (will create)",
        deployEnv.count
          ? `env vars ${deployEnv.count} would load`
          : "env vars none",
        "",
        formatAwsResourcePlan(nextMode),
      ].join("\n"),
      "Plan",
    );
    aftOutro(pc.yellow("Dry run — no AWS calls, no changes made."));
    return;
  }

  const login = aftSpinner();
  login.start("Checking AWS login…");

  let aws;
  try {
    aws = await createAwsClients({
      region: opts.region ?? config?.region,
      profile: opts.profile,
    });
  } catch (err) {
    login.fail("AWS login failed");
    printFriendlyError(err, "Could not use AWS credentials");
    aftNote(
      [
        "aws configure",
        "aws sso login --profile my-profile",
        "aft deploy --profile my-profile",
      ].join("\n"),
      "Try",
    );
    process.exit(1);
  }

  login.succeed(
    `AWS ready · ${aws.accountId} · ${aws.region}` +
      (aws.profile ? ` · profile ${aws.profile}` : ""),
  );

  aftNote(formatAwsResourcePlan(nextMode), "Your AWS");

  // Gate CDN before build / storage — new accounts often need Support verification.
  {
    const check = aftSpinner();
    check.start("Checking CDN access…");
    try {
      await assertCloudFrontCreateAccess(aws.cloudfront, aws.accountId);
      check.succeed("CDN access ok");
    } catch (err) {
      check.fail("CDN not available on this AWS account");
      printFriendlyError(err);
      process.exit(1);
    }
  }

  if (isSsr) {
    try {
      await deploySsr({
        cwd,
        project,
        config,
        aws,
        state: loadState(cwd),
        skipBuild: opts.skipBuild === true,
        dryRun: false,
        invalidate: opts.invalidate,
        deployEnv,
      });
    } catch (err) {
      printFriendlyError(err);
      if (loadState(cwd)?.bucket) {
        aftNote(destroyHintAfterPartialDeploy(), "Cleanup");
      }
      process.exit(1);
    }
    return;
  }

  let checkpointed = false;

  const shouldBuild =
    opts.skipBuild === true
      ? false
      : opts.build === true
        ? true
        : config?.build !== false && Boolean(detected.buildScript);

  if (shouldBuild && detected.buildScript) {
    const buildSpinner = aftSpinner();
    buildSpinner.start(`Building (${detected.buildScript})…`);
    try {
      await runBuild(
        cwd,
        detected.buildScript,
        (line) => {
          buildSpinner.message(line.slice(0, 80));
        },
        mergeBuildEnv(deployEnv),
      );
      buildSpinner.succeed("Build complete");
    } catch (err) {
      buildSpinner.fail("Build failed");
      printFriendlyError(err, "Build failed");
      process.exit(1);
    }
  }

  if (!existsSync(absDir)) {
    printFriendlyError(
      new Error(
        `Deploy directory not found: ${dir}\nBuild your app first, or pass --dir.`,
      ),
      "Nothing to upload",
    );
    process.exit(1);
  }

  if (!existsSync(join(absDir, "index.html"))) {
    printFriendlyError(
      new Error(
        `No index.html in ${dir}/\nRun your build so the output folder is complete.`,
      ),
      "Nothing to upload",
    );
    process.exit(1);
  }

  const region = aws.region;
  const bucket = state?.bucket ?? bucketName(project, aws.accountId);
  const deployId = newDeployId();
  const s3Prefix = deployS3Prefix(deployId);

  aftLog.step(`Uploading from ${dir}/ → ${s3Prefix}/`);

  /** True only if we created the bucket in this run (safe to roll back). */
  let createdBucketThisRun = false;

  try {
    const bucketSpinner = aftSpinner();
    bucketSpinner.start("Creating storage…");
    try {
      createdBucketThisRun = await ensureBucket(aws.s3, bucket, region);
      checkpointState(
        {
          bucket,
          region,
          accountId: aws.accountId,
          mode: "static",
          projectId: state?.projectId,
        },
        cwd,
      );
      checkpointed = true;
      bucketSpinner.succeed(
        createdBucketThisRun ? "Storage ready" : "Using existing storage",
      );
    } catch (err) {
      bucketSpinner.fail("Storage setup failed");
      throw err;
    }

    const existingId =
      state?.mode !== "ssr" ? state?.distributionId : undefined;

    const cfSpinner = aftSpinner();
    cfSpinner.start(
      existingId
        ? "Connecting CDN…"
        : "Setting up CDN (first time can take a minute)…",
    );

    let dist;
    try {
      dist = await ensureDistribution(aws.cloudfront, {
        bucket,
        region,
        project,
        spa: config?.spa !== false,
        existingId,
      });
      checkpointState(
        {
          bucket,
          region,
          accountId: aws.accountId,
          mode: "static",
          projectId: state?.projectId,
          distributionId: dist.id,
          domainName: dist.domainName,
          oacId: dist.oacId,
          oacName: dist.oacName,
        },
        cwd,
      );
      cfSpinner.succeed(dist.created ? "CDN ready" : "Using existing CDN");
    } catch (err) {
      cfSpinner.fail("CDN setup failed");
      if (createdBucketThisRun && !loadState(cwd)?.distributionId) {
        const clean = aftSpinner();
        clean.start("Cleaning up unused storage…");
        try {
          await deleteBucket(aws.s3, bucket);
          clean.succeed("Cleaned up unused storage");
        } catch {
          clean.warn(
            `Left behind bucket ${bucket} — delete it in the S3 console if needed`,
          );
        }
      }
      throw err;
    }

    const policySpinner = aftSpinner();
    policySpinner.start("Locking storage to CDN…");
    try {
      await putBucketPolicyForOac(aws.s3, bucket, dist.arn);
      policySpinner.succeed("Storage locked to CDN");
    } catch (err) {
      policySpinner.fail("Could not lock storage to CDN");
      throw err;
    }

    const uploadSpinner = aftSpinner();
    uploadSpinner.start(`Uploading files (${deployId})…`);
    let uploaded: number;
    let bytes: number;
    try {
      const sync = await syncDirectory(
        aws.s3,
        bucket,
        absDir,
        (msg) => {
          uploadSpinner.message(msg);
        },
        { keyPrefix: s3Prefix, immutableDeployId: deployId },
      );
      uploaded = sync.uploaded;
      bytes = sync.bytes;
      uploadSpinner.succeed(
        `Uploaded ${uploaded} files (${formatBytes(bytes)})`,
      );
    } catch (err) {
      uploadSpinner.fail("Upload failed");
      throw err;
    }

    const routeSpinner = aftSpinner();
    routeSpinner.start(
      isProductionEnv(deployEnvName)
        ? "Wiring production + preview URLs…"
        : `Wiring ${deployEnvName} + preview URLs…`,
    );
    try {
      await ensureDeployPreviewRouting(aws.cloudfront, {
        distributionId: dist.id,
        project,
      });
      await setEnvironmentOriginPath(aws.cloudfront, {
        distributionId: dist.id,
        project,
        env: deployEnvName,
        deployPrefix: s3Prefix,
      });
      routeSpinner.succeed("Deploy URLs ready");
    } catch (err) {
      routeSpinner.fail("Could not wire deploy URLs");
      throw err;
    }

    if (opts.invalidate !== false && dist.id) {
      const inv = aftSpinner();
      inv.start("Refreshing CDN cache…");
      try {
        await invalidateDistribution(aws.cloudfront, dist.id);
        inv.succeed("CDN cache refresh started");
      } catch (err) {
        inv.fail("CDN cache refresh failed");
        throw err;
      }
    }

    const url = environmentUrl(dist.domainName, deployEnvName);
    const immutableUrl = previewUrl(dist.domainName, deployId);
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

    const summary = buildDeploySummary({
      framework: detected.label,
      mode: "static",
      assetsDir: absDir,
      envVarCount: deployEnv.count,
    });
    saveDeploySummary(summary, cwd);

    const deployment = recordDeployment({
      projectId: projectRow.id,
      id: deployId,
      status: "success",
      url,
      previewUrl: immutableUrl,
      s3Prefix,
      isCurrent: true,
      environment: deployEnvName,
      bytesUploaded: bytes,
      durationMs,
      estimatedCostUsd: cost.totalUsd,
      summary,
    });

    const currentByEnv = { ...(state?.currentByEnv ?? {}) };
    if (state?.currentDeployId && !currentByEnv[DEFAULT_ENV]) {
      currentByEnv[DEFAULT_ENV] = state.currentDeployId;
    }
    currentByEnv[deployEnvName] = deployId;

    saveState(
      {
        projectId: projectRow.id,
        accountId: aws.accountId,
        bucket,
        region,
        distributionId: dist.id,
        domainName: dist.domainName,
        lastDeployAt: new Date().toISOString(),
        mode: "static",
        currentByEnv,
        currentDeployId: isProductionEnv(deployEnvName)
          ? deployId
          : state?.currentDeployId ?? currentByEnv[DEFAULT_ENV],
        oacId: dist.oacId,
        oacName: dist.oacName,
        cloudFrontFunctionNames: [
          ...new Set([
            ...(state?.cloudFrontFunctionNames ?? []),
            ...aftCloudFrontFunctionNames(project),
            aftPreviewFunctionName(project),
            aftEnvFunctionName(project),
          ]),
        ],
      },
      cwd,
    );

    printDeploySummary(summary);

    aftNote(
      [
        pc.bold(pc.cyan(url)),
        `env         ${deployEnvName}`,
        `immutable   ${immutableUrl}`,
        `took        ${formatDurationMs(durationMs)}`,
        `${cost.label}`,
        `project ${projectRow.id}  ·  deploy ${deployment.id}`,
        `Rollback: aft rollback ${deployment.id} --env ${deployEnvName}`,
        dist.created
          ? "New CDN can take 5–15 minutes worldwide."
          : "",
        "Workset: aft ui",
      ]
        .filter(Boolean)
        .join("\n"),
      "Live",
    );
    aftOutro("Deployed to your AWS account");
  } catch (err) {
    printFriendlyError(err);
    if (checkpointed || loadState(cwd)?.bucket) {
      aftNote(destroyHintAfterPartialDeploy(), "Cleanup");
    }
    process.exit(1);
  }
}
