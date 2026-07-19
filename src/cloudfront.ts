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
  GetDistributionCommand,
  GetDistributionConfigCommand,
  UpdateDistributionCommand,
  DeleteDistributionCommand,
  ListOriginAccessControlsCommand,
} from "@aws-sdk/client-cloudfront";
import type { CloudFrontClient } from "@aws-sdk/client-cloudfront";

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
): Promise<{ id: string; domainName: string; arn: string; created: boolean }> {
  if (opts.existingId) {
    const got = await cf.send(
      new GetDistributionCommand({ Id: opts.existingId }),
    );
    const dist = got.Distribution;
    if (!dist?.Id || !dist.DomainName || !dist.ARN) {
      throw new Error(`CloudFront distribution ${opts.existingId} not found`);
    }
    return {
      id: dist.Id,
      domainName: dist.DomainName,
      arn: dist.ARN,
      created: false,
    };
  }

  const oacName = `aft-${opts.project}`.slice(0, 64);
  const oacId = await findOrCreateOac(cf, oacName);

  // Regional S3 website endpoints are NOT used — REST origin + OAC.
  const originDomain =
    opts.region === "us-east-1"
      ? `${opts.bucket}.s3.amazonaws.com`
      : `${opts.bucket}.s3.${opts.region}.amazonaws.com`;

  const created = await cf.send(
    new CreateDistributionCommand({
      DistributionConfig: {
        CallerReference: `aft-${opts.project}-${Date.now()}`,
        Comment: `aft deploy for ${opts.project}`,
        Enabled: true,
        DefaultRootObject: "index.html",
        Origins: {
          Quantity: 1,
          Items: [
            {
              Id: "s3-origin",
              DomainName: originDomain,
              OriginAccessControlId: oacId,
              // API still requires S3OriginConfig even when using OAC;
              // OriginAccessIdentity must be empty string.
              S3OriginConfig: {
                OriginAccessIdentity: "",
              },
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
  };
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
 * Disable then delete a CloudFront distribution.
 * Disable is async — caller should poll until Deployed before delete.
 */
export async function disableDistribution(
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
  if (config.Enabled) {
    config.Enabled = false;
    await cf.send(
      new UpdateDistributionCommand({
        Id: distributionId,
        IfMatch: etag,
        DistributionConfig: config,
      }),
    );
  }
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
