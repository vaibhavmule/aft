/**
 * aft — CloudFront helpers
 *
 * Creates a distribution in front of the private S3 bucket with:
 * - Origin Access Control (OAC)
 * - HTTPS redirect
 * - SPA fallback (403/404 → /index.html) like Firebase Hosting rewrites
 */
import {
  CreateDistributionCommand,
  CreateInvalidationCommand,
  CreateOriginAccessControlCommand,
  CreateFunctionCommand,
  DescribeFunctionCommand,
  GetDistributionCommand,
  GetDistributionConfigCommand,
  UpdateDistributionCommand,
  UpdateFunctionCommand,
  PublishFunctionCommand,
  DeleteDistributionCommand,
  DeleteOriginAccessControlCommand,
  DeleteFunctionCommand,
  GetOriginAccessControlCommand,
  ListOriginAccessControlsCommand,
} from "@aws-sdk/client-cloudfront";
import type {
  CacheBehavior,
  CloudFrontClient,
  Origin,
} from "@aws-sdk/client-cloudfront";
import { DEPLOY_PREVIEW_FUNCTION_CODE } from "./deploy-urls.js";
import {
  ENV_ALIAS_FUNCTION_CODE,
  envOriginId,
  envPathPattern,
  isProductionEnv,
} from "./environments.js";
import {
  aftEnvFunctionName,
  aftOacName,
  aftPreviewFunctionName,
} from "./resource-names.js";
import { awsErrorMatches } from "./errors.js";

/** True when CloudFront reports the distribution id doesn't exist. */
function isNoSuchDistributionError(err: unknown): boolean {
  const e = err as { name?: string; Code?: string };
  return (e?.name ?? e?.Code) === "NoSuchDistribution";
}

/**
 * A complete S3 origin for UpdateDistribution. Like cache behaviors,
 * origins added via update are rejected when required fields are missing
 * (e.g. IllegalUpdate: "The 'OriginCustomHeaders' field is missing").
 */
function aftS3Origin(opts: {
  id: string;
  domainName: string;
  originAccessControlId?: string;
}): Origin {
  return {
    Id: opts.id,
    DomainName: opts.domainName,
    OriginAccessControlId: opts.originAccessControlId,
    OriginPath: "",
    CustomHeaders: { Quantity: 0, Items: [] },
    S3OriginConfig: { OriginAccessIdentity: "" },
    ConnectionAttempts: 3,
    ConnectionTimeout: 10,
    OriginShield: { Enabled: false },
  };
}

/**
 * A GET/HEAD cache behavior that routes to an S3 origin via a viewer-request
 * CloudFront Function. UpdateDistribution rejects behaviors missing required
 * flags (e.g. `SmoothStreaming`), so build every added behavior here.
 */
function aftS3CacheBehavior(opts: {
  pathPattern: string;
  targetOriginId: string;
  functionArn: string;
}): CacheBehavior {
  return {
    PathPattern: opts.pathPattern,
    TargetOriginId: opts.targetOriginId,
    ViewerProtocolPolicy: "redirect-to-https",
    AllowedMethods: {
      Quantity: 2,
      Items: ["GET", "HEAD"],
      CachedMethods: { Quantity: 2, Items: ["GET", "HEAD"] },
    },
    Compress: true,
    SmoothStreaming: false,
    FieldLevelEncryptionId: "",
    // AWS managed policies (stable IDs): CachingOptimized + CORS-S3Origin.
    CachePolicyId: "658327ea-f89d-4fab-a63d-7e88639e58f6",
    OriginRequestPolicyId: "88a5eaf4-2fd4-4709-b370-b4c650ea3fcf",
    LambdaFunctionAssociations: { Quantity: 0, Items: [] },
    FunctionAssociations: {
      Quantity: 1,
      Items: [
        {
          FunctionARN: opts.functionArn,
          EventType: "viewer-request",
        },
      ],
    },
  };
}

/** Reuse an existing OAC by name when possible (idempotent deploys). */
async function findOrCreateOac(
  cf: CloudFrontClient,
  name: string,
): Promise<string> {
  const listed = await cf.send(new ListOriginAccessControlsCommand({}));
  const existing = listed.OriginAccessControlList?.Items?.find(
    (i) => i.Name === name,
  );
  if (existing?.Id) return existing.Id;

  const created = await cf.send(
    new CreateOriginAccessControlCommand({
      OriginAccessControlConfig: {
        Name: name,
        Description: `aft OAC for ${name}`,
        SigningProtocol: "sigv4",
        SigningBehavior: "always",
        OriginAccessControlOriginType: "s3",
      },
    }),
  );

  const id = created.OriginAccessControl?.Id;
  if (!id) throw new Error("Failed to create Origin Access Control");
  return id;
}

/**
 * Return existing distribution from state, or create one for this project.
 * First create can take several minutes to become globally available.
 */
export async function ensureDistribution(
  cf: CloudFrontClient,
  opts: {
    bucket: string;
    region: string;
    project: string;
    spa: boolean;
    existingId?: string;
  },
): Promise<{
  id: string;
  domainName: string;
  arn: string;
  created: boolean;
  oacId: string;
  oacName: string;
}> {
  if (opts.existingId) {
    // Stale state can reference a distribution that was already deleted
    // (e.g. a failed deploy that was destroyed). Treat "not found" as
    // "create fresh" rather than hard-failing the retry.
    let dist;
    try {
      const got = await cf.send(
        new GetDistributionCommand({ Id: opts.existingId }),
      );
      dist = got.Distribution;
    } catch (err) {
      if (!isNoSuchDistributionError(err)) throw err;
    }
    if (dist?.Id && dist.DomainName && dist.ARN) {
      const oacName = aftOacName(opts.project);
      const oacId =
        dist.DistributionConfig?.Origins?.Items?.[0]?.OriginAccessControlId ??
        (await findOrCreateOac(cf, oacName));
      return {
        id: dist.Id,
        domainName: dist.DomainName,
        arn: dist.ARN,
        created: false,
        oacId,
        oacName,
      };
    }
    // fall through to create a new distribution
  }

  const oacName = aftOacName(opts.project);
  const oacId = await findOrCreateOac(cf, oacName);

  // Regional S3 website endpoints are NOT used — REST origin + OAC.
  const originDomain =
    opts.region === "us-east-1"
      ? `${opts.bucket}.s3.amazonaws.com`
      : `${opts.bucket}.s3.${opts.region}.amazonaws.com`;

  // Two origins, same bucket:
  // - s3-origin: production (/) via OriginPath /deploys/{current}
  // - s3-origin-raw: immutable /d/{depId}/* (no OriginPath; CF Function rewrites)
  const s3OriginBase = {
    DomainName: originDomain,
    OriginAccessControlId: oacId,
    // API still requires S3OriginConfig even when using OAC;
    // OriginAccessIdentity must be empty string.
    S3OriginConfig: {
      OriginAccessIdentity: "",
    },
  };

  const created = await cf.send(
    new CreateDistributionCommand({
      DistributionConfig: {
        CallerReference: `aft-${opts.project}-${Date.now()}`,
        Comment: `aft deploy for ${opts.project}`,
        Enabled: true,
        DefaultRootObject: "index.html",
        Origins: {
          Quantity: 2,
          Items: [
            {
              Id: "s3-origin",
              ...s3OriginBase,
            },
            {
              Id: "s3-origin-raw",
              ...s3OriginBase,
            },
          ],
        },
        DefaultCacheBehavior: {
          TargetOriginId: "s3-origin",
          ViewerProtocolPolicy: "redirect-to-https",
          AllowedMethods: {
            Quantity: 2,
            Items: ["GET", "HEAD"],
            CachedMethods: { Quantity: 2, Items: ["GET", "HEAD"] },
          },
          Compress: true,
          // AWS managed policies (stable IDs):
          CachePolicyId: "658327ea-f89d-4fab-a63d-7e88639e58f6", // CachingOptimized
          OriginRequestPolicyId: "88a5eaf4-2fd4-4709-b370-b4c650ea3fcf", // CORS-S3Origin
        },
        // Client-side routers (React Router, etc.) need this Firebase-like rewrite.
        ...(opts.spa
          ? {
              CustomErrorResponses: {
                Quantity: 2,
                Items: [
                  {
                    ErrorCode: 403,
                    ResponsePagePath: "/index.html",
                    ResponseCode: "200",
                    ErrorCachingMinTTL: 0,
                  },
                  {
                    ErrorCode: 404,
                    ResponsePagePath: "/index.html",
                    ResponseCode: "200",
                    ErrorCachingMinTTL: 0,
                  },
                ],
              },
            }
          : {}),
      },
    }),
  );

  const dist = created.Distribution;
  if (!dist?.Id || !dist.DomainName || !dist.ARN) {
    throw new Error("Failed to create CloudFront distribution");
  }

  return {
    id: dist.Id,
    domainName: dist.DomainName,
    arn: dist.ARN,
    created: true,
    oacId,
    oacName,
  };
}

/**
 * Point production (/) at an immutable deploy prefix via S3 OriginPath.
 * OriginPath must start with / and must not end with /.
 */
export async function setProductionOriginPath(
  cf: CloudFrontClient,
  distributionId: string,
  deployPrefix: string,
) {
  const originPath = `/${deployPrefix.replace(/^\/+|\/+$/g, "")}`;
  const got = await cf.send(
    new GetDistributionConfigCommand({ Id: distributionId }),
  );
  const config = got.DistributionConfig;
  const etag = got.ETag;
  if (!config?.Origins?.Items?.length || !etag) {
    throw new Error(`Cannot load CloudFront config for ${distributionId}`);
  }

  const origin =
    config.Origins.Items.find((o) => o.Id === "s3-origin") ??
    config.Origins.Items[0];
  if (!origin) throw new Error("No S3 origin on distribution");
  origin.OriginPath = originPath;

  await cf.send(
    new UpdateDistributionCommand({
      Id: distributionId,
      IfMatch: etag,
      DistributionConfig: config,
    }),
  );
}

/**
 * Point production (/) or a named env (/e/{env}/) at an immutable deploy prefix.
 */
export async function setEnvironmentOriginPath(
  cf: CloudFrontClient,
  opts: {
    distributionId: string;
    project: string;
    env: string;
    deployPrefix: string;
  },
) {
  if (isProductionEnv(opts.env)) {
    await setProductionOriginPath(cf, opts.distributionId, opts.deployPrefix);
    return;
  }

  await ensureEnvAliasRouting(cf, {
    distributionId: opts.distributionId,
    project: opts.project,
    env: opts.env,
  });

  const originPath = `/${opts.deployPrefix.replace(/^\/+|\/+$/g, "")}`;
  const got = await cf.send(
    new GetDistributionConfigCommand({ Id: opts.distributionId }),
  );
  const config = got.DistributionConfig;
  const etag = got.ETag;
  if (!config?.Origins?.Items?.length || !etag) {
    throw new Error(`Cannot load CloudFront config for ${opts.distributionId}`);
  }

  const originId = envOriginId(opts.env);
  const origin = config.Origins.Items.find((o) => o.Id === originId);
  if (!origin) {
    throw new Error(`Missing origin ${originId} after ensureEnvAliasRouting`);
  }
  origin.OriginPath = originPath;

  await cf.send(
    new UpdateDistributionCommand({
      Id: opts.distributionId,
      IfMatch: etag,
      DistributionConfig: config,
    }),
  );
}

/** Ensure /e/{env}/* behavior + strip function + dedicated origin. */
export async function ensureEnvAliasRouting(
  cf: CloudFrontClient,
  opts: { distributionId: string; project: string; env: string },
) {
  if (isProductionEnv(opts.env)) return;

  const fnName = aftEnvFunctionName(opts.project);
  const functionArn = await ensureCloudFrontFunction(cf, {
    name: fnName,
    comment: "aft named-env path stripper (/e/{env})",
    code: ENV_ALIAS_FUNCTION_CODE,
  });

  const got = await cf.send(
    new GetDistributionConfigCommand({ Id: opts.distributionId }),
  );
  const config = got.DistributionConfig;
  const etag = got.ETag;
  if (!config?.Origins?.Items || !etag) {
    throw new Error(`Cannot load CloudFront config for ${opts.distributionId}`);
  }

  let dirty = false;
  const originId = envOriginId(opts.env);
  const template =
    config.Origins.Items.find((o) => o.Id === "s3-origin") ??
    config.Origins.Items[0];
  if (!template?.DomainName) {
    throw new Error("No S3 origin to clone for env routing");
  }

  if (!config.Origins.Items.some((o) => o.Id === originId)) {
    config.Origins.Items.push(
      aftS3Origin({
        id: originId,
        domainName: template.DomainName,
        originAccessControlId: template.OriginAccessControlId,
      }),
    );
    config.Origins.Quantity = config.Origins.Items.length;
    dirty = true;
  }

  const pattern = envPathPattern(opts.env);
  const behaviors = config.CacheBehaviors?.Items ?? [];
  const idx = behaviors.findIndex((b) => b.PathPattern === pattern);
  if (idx === -1) {
    behaviors.unshift(
      aftS3CacheBehavior({
        pathPattern: pattern,
        targetOriginId: originId,
        functionArn,
      }),
    );
    config.CacheBehaviors = { Quantity: behaviors.length, Items: behaviors };
    dirty = true;
  } else {
    const b = behaviors[idx];
    if (b && b.TargetOriginId !== originId) {
      b.TargetOriginId = originId;
      dirty = true;
    }
    const assoc = b?.FunctionAssociations?.Items?.[0];
    if (b && assoc?.FunctionARN !== functionArn) {
      b.FunctionAssociations = {
        Quantity: 1,
        Items: [
          {
            FunctionARN: functionArn,
            EventType: "viewer-request",
          },
        ],
      };
      dirty = true;
    }
  }

  if (!dirty) return;

  await cf.send(
    new UpdateDistributionCommand({
      Id: opts.distributionId,
      IfMatch: etag,
      DistributionConfig: config,
    }),
  );
}

/**
 * Ensure raw S3 origin + /d/* behavior + CloudFront Function for immutable
 * deploy preview URLs. Safe to call on every deploy (idempotent).
 */
export async function ensureDeployPreviewRouting(
  cf: CloudFrontClient,
  opts: { distributionId: string; project: string },
) {
  const fnName = aftPreviewFunctionName(opts.project);
  const functionArn = await ensureCloudFrontFunction(cf, {
    name: fnName,
    comment: "aft immutable deploy preview rewriter",
    code: DEPLOY_PREVIEW_FUNCTION_CODE,
  });

  const got = await cf.send(
    new GetDistributionConfigCommand({ Id: opts.distributionId }),
  );
  const config = got.DistributionConfig;
  const etag = got.ETag;
  if (!config?.Origins?.Items || !etag) {
    throw new Error(`Cannot load CloudFront config for ${opts.distributionId}`);
  }

  let dirty = false;

  const hasRaw = config.Origins.Items.some((o) => o.Id === "s3-origin-raw");
  if (!hasRaw) {
    const template =
      config.Origins.Items.find((o) => o.Id === "s3-origin") ??
      config.Origins.Items[0];
    if (!template?.DomainName) {
      throw new Error("No S3 origin to clone for preview routing");
    }
    config.Origins.Items.push(
      aftS3Origin({
        id: "s3-origin-raw",
        domainName: template.DomainName,
        originAccessControlId: template.OriginAccessControlId,
      }),
    );
    config.Origins.Quantity = config.Origins.Items.length;
    dirty = true;
  }

  const behaviors = config.CacheBehaviors?.Items ?? [];
  const previewIdx = behaviors.findIndex((b) => b.PathPattern === "d/*");
  if (previewIdx === -1) {
    behaviors.unshift(
      aftS3CacheBehavior({
        pathPattern: "d/*",
        targetOriginId: "s3-origin-raw",
        functionArn,
      }),
    );
    config.CacheBehaviors = {
      Quantity: behaviors.length,
      Items: behaviors,
    };
    dirty = true;
  } else {
    const b = behaviors[previewIdx];
    if (b && b.TargetOriginId !== "s3-origin-raw") {
      b.TargetOriginId = "s3-origin-raw";
      dirty = true;
    }
    const assoc = b?.FunctionAssociations?.Items?.[0];
    if (b && assoc?.FunctionARN !== functionArn) {
      b.FunctionAssociations = {
        Quantity: 1,
        Items: [
          {
            FunctionARN: functionArn,
            EventType: "viewer-request",
          },
        ],
      };
      dirty = true;
    }
  }

  if (!dirty) return;

  await cf.send(
    new UpdateDistributionCommand({
      Id: opts.distributionId,
      IfMatch: etag,
      DistributionConfig: config,
    }),
  );
}

function isMissingFunction(err: unknown) {
  const name = (err as { name?: string }).name ?? "";
  const msg = err instanceof Error ? err.message : String(err);
  return (
    name === "NoSuchFunctionExists" ||
    /NoSuchFunctionExists|does not exist/i.test(msg)
  );
}

async function ensureCloudFrontFunction(
  cf: CloudFrontClient,
  opts: { name: string; comment: string; code: string },
): Promise<string> {
  const code = Buffer.from(opts.code, "utf8");
  const fnConfig = {
    Comment: opts.comment,
    Runtime: "cloudfront-js-2.0" as const,
  };

  try {
    const described = await cf.send(
      new DescribeFunctionCommand({ Name: opts.name, Stage: "DEVELOPMENT" }),
    );
    const etag = described.ETag;
    if (!etag) throw new Error(`Missing ETag for function ${opts.name}`);
    await cf.send(
      new UpdateFunctionCommand({
        Name: opts.name,
        IfMatch: etag,
        FunctionConfig: fnConfig,
        FunctionCode: code,
      }),
    );
  } catch (err) {
    if (!isMissingFunction(err)) throw err;
    await cf.send(
      new CreateFunctionCommand({
        Name: opts.name,
        FunctionConfig: fnConfig,
        FunctionCode: code,
      }),
    );
  }

  const ready = await cf.send(
    new DescribeFunctionCommand({ Name: opts.name, Stage: "DEVELOPMENT" }),
  );
  const pubEtag = ready.ETag;
  if (!pubEtag) throw new Error(`Missing ETag publishing function ${opts.name}`);
  const published = await cf.send(
    new PublishFunctionCommand({ Name: opts.name, IfMatch: pubEtag }),
  );
  const arn = published.FunctionSummary?.FunctionMetadata?.FunctionARN;
  if (arn) return arn;

  const live = await cf.send(
    new DescribeFunctionCommand({ Name: opts.name, Stage: "LIVE" }),
  );
  const liveArn = live.FunctionSummary?.FunctionMetadata?.FunctionARN;
  if (!liveArn) throw new Error(`No ARN for CloudFront Function ${opts.name}`);
  return liveArn;
}

/** Bust CDN cache after upload so users see the new version. */
export async function invalidateDistribution(
  cf: CloudFrontClient,
  distributionId: string,
) {
  await cf.send(
    new CreateInvalidationCommand({
      DistributionId: distributionId,
      InvalidationBatch: {
        CallerReference: `aft-${Date.now()}`,
        Paths: { Quantity: 1, Items: ["/*"] },
      },
    }),
  );
}

/**
 * Prepare a distribution for deletion: disable + replace origins with a
 * dummy host so updates succeed even if the S3 bucket is already gone.
 */
export async function prepareDistributionForDeletion(
  cf: CloudFrontClient,
  distributionId: string,
) {
  const got = await cf.send(
    new GetDistributionConfigCommand({ Id: distributionId }),
  );
  const config = got.DistributionConfig;
  const etag = got.ETag;
  if (!config || !etag) {
    throw new Error(`Cannot load CloudFront config for ${distributionId}`);
  }

  const alreadyDisabled = config.Enabled === false;
  config.Enabled = false;
  // Detach from possibly-deleted S3 so UpdateDistribution succeeds.
  config.Origins = {
    Quantity: 1,
    Items: [
      {
        Id: "dummy-origin",
        DomainName: "example.com",
        OriginPath: "",
        CustomHeaders: { Quantity: 0 },
        CustomOriginConfig: {
          HTTPPort: 80,
          HTTPSPort: 443,
          OriginProtocolPolicy: "https-only",
          OriginSslProtocols: { Quantity: 1, Items: ["TLSv1.2"] },
          OriginReadTimeout: 30,
          OriginKeepaliveTimeout: 5,
        },
        ConnectionAttempts: 3,
        ConnectionTimeout: 10,
      },
    ],
  };
  if (config.DefaultCacheBehavior) {
    config.DefaultCacheBehavior.TargetOriginId = "dummy-origin";
    config.DefaultCacheBehavior.FunctionAssociations = {
      Quantity: 0,
      Items: [],
    };
  }
  if (config.CacheBehaviors?.Items) {
    for (const b of config.CacheBehaviors.Items) {
      b.TargetOriginId = "dummy-origin";
      b.FunctionAssociations = { Quantity: 0, Items: [] };
    }
  }

  if (alreadyDisabled) {
    // Still update to clear broken S3 origins / function associations.
  }

  await cf.send(
    new UpdateDistributionCommand({
      Id: distributionId,
      IfMatch: etag,
      DistributionConfig: config,
    }),
  );
}

/** @deprecated use prepareDistributionForDeletion */
export async function disableDistribution(
  cf: CloudFrontClient,
  distributionId: string,
) {
  await prepareDistributionForDeletion(cf, distributionId);
}

export async function waitDistributionDeployed(
  cf: CloudFrontClient,
  distributionId: string,
  timeoutMs = 15 * 60_000,
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const got = await cf.send(
      new GetDistributionCommand({ Id: distributionId }),
    );
    if (got.Distribution?.Status === "Deployed") return;
    await new Promise((r) => setTimeout(r, 10_000));
  }
  throw new Error(
    `Timed out waiting for CloudFront ${distributionId} to reach Deployed`,
  );
}

export async function deleteDistribution(
  cf: CloudFrontClient,
  distributionId: string,
) {
  const got = await cf.send(
    new GetDistributionConfigCommand({ Id: distributionId }),
  );
  const etag = got.ETag;
  if (!etag) throw new Error(`Missing ETag for ${distributionId}`);
  await cf.send(
    new DeleteDistributionCommand({ Id: distributionId, IfMatch: etag }),
  );
}

export async function deleteCloudFrontFunctionByName(
  cf: CloudFrontClient,
  name: string,
): Promise<boolean> {
  try {
    const described = await cf.send(
      new DescribeFunctionCommand({ Name: name, Stage: "DEVELOPMENT" }),
    );
    const etag = described.ETag;
    if (!etag) return false;
    await cf.send(new DeleteFunctionCommand({ Name: name, IfMatch: etag }));
    return true;
  } catch (err) {
    if (isMissingFunction(err)) return false;
    throw err;
  }
}

export async function deleteOriginAccessControlByName(
  cf: CloudFrontClient,
  name: string,
): Promise<boolean> {
  const listed = await cf.send(new ListOriginAccessControlsCommand({}));
  const item = listed.OriginAccessControlList?.Items?.find((i) => i.Name === name);
  if (!item?.Id) return false;
  const got = await cf.send(
    new GetOriginAccessControlCommand({ Id: item.Id }),
  );
  const etag = got.ETag;
  if (!etag) return false;
  await cf.send(
    new DeleteOriginAccessControlCommand({ Id: item.Id, IfMatch: etag }),
  );
  return true;
}

export async function deleteOriginAccessControlById(
  cf: CloudFrontClient,
  id: string,
): Promise<boolean> {
  try {
    const got = await cf.send(new GetOriginAccessControlCommand({ Id: id }));
    const etag = got.ETag;
    if (!etag) return false;
    await cf.send(
      new DeleteOriginAccessControlCommand({ Id: id, IfMatch: etag }),
    );
    return true;
  } catch (err) {
    if (awsErrorMatches(err, /NoSuchOriginAccessControl|NotFound|404/i))
      return false;
    throw err;
  }
}
