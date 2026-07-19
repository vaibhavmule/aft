/**
 * aft — CloudFront for Next.js SSR (OpenNext)
 *
 * Origins: S3 (static assets) + Lambda Function URLs (server, image) with
 * Lambda OAC (sigv4). Behaviors route `/_next/static/*` and public files to
 * S3; `/_next/image*` to image Lambda; everything else to the server Lambda.
 *
 * On redeploy, UpdateDistribution keeps origins/behaviors in sync.
 */
import {
  CreateDistributionCommand,
  UpdateDistributionCommand,
  GetDistributionConfigCommand,
  CreateOriginAccessControlCommand,
  CreateFunctionCommand,
  UpdateFunctionCommand,
  PublishFunctionCommand,
  DescribeFunctionCommand,
  GetDistributionCommand,
  ListOriginAccessControlsCommand,
  FunctionRuntime,
  type CloudFrontClient,
  type CacheBehavior,
  type Origin,
  type DistributionConfig,
} from "@aws-sdk/client-cloudfront";
import {
  aftLambdaOacName,
  aftOacName,
  aftXfhFunctionName,
} from "./resource-names.js";

const CACHE_OPTIMIZED = "658327ea-f89d-4fab-a63d-7e88639e58f6";
const CACHE_DISABLED = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad";
/** AllViewerExceptHostHeader — Host rewritten; OpenNext needs x-forwarded-host. */
const ORIGIN_REQ_ALL_EXCEPT_HOST = "b689b0a8-53d0-40ab-baf2-68738e2966ac";
const CORS_S3_ORIGIN = "88a5eaf4-2fd4-4709-b370-b4c650ea3fcf";

const X_FORWARDED_HOST_FN = `
function handler(event) {
  var request = event.request;
  if (request.headers.host) {
    request.headers["x-forwarded-host"] = { value: request.headers.host.value };
  }
  return request;
}
`;

async function findOrCreateOac(
  cf: CloudFrontClient,
  name: string,
  originType: "s3" | "lambda",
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
        Description: `aft OAC (${originType}) for ${name}`,
        SigningProtocol: "sigv4",
        SigningBehavior: "always",
        OriginAccessControlOriginType: originType,
      },
    }),
  );
  const id = created.OriginAccessControl?.Id;
  if (!id) throw new Error(`Failed to create ${originType} Origin Access Control`);
  return id;
}

/** CloudFront Function that sets x-forwarded-host (needed by OpenNext). */
async function ensureForwardHostFunction(
  cf: CloudFrontClient,
  name: string,
): Promise<string> {
  try {
    const desc = await cf.send(
      new DescribeFunctionCommand({ Name: name, Stage: "DEVELOPMENT" }),
    );
    if (desc.ETag) {
      const updated = await cf.send(
        new UpdateFunctionCommand({
          Name: name,
          IfMatch: desc.ETag,
          FunctionConfig: {
            Comment: "aft OpenNext x-forwarded-host",
            Runtime: FunctionRuntime.cloudfront_js_2_0,
          },
          FunctionCode: Buffer.from(X_FORWARDED_HOST_FN),
        }),
      );
      await cf.send(
        new PublishFunctionCommand({
          Name: name,
          IfMatch: updated.ETag!,
        }),
      );
    }
  } catch {
    const created = await cf.send(
      new CreateFunctionCommand({
        Name: name,
        FunctionConfig: {
          Comment: "aft OpenNext x-forwarded-host",
          Runtime: FunctionRuntime.cloudfront_js_2_0,
        },
        FunctionCode: Buffer.from(X_FORWARDED_HOST_FN),
      }),
    );
    await cf.send(
      new PublishFunctionCommand({
        Name: name,
        IfMatch: created.ETag!,
      }),
    );
  }

  const live = await cf.send(
    new DescribeFunctionCommand({ Name: name, Stage: "LIVE" }),
  );
  const arn = live.FunctionSummary?.FunctionMetadata?.FunctionARN;
  if (!arn) throw new Error(`CloudFront Function ${name} has no ARN`);
  return arn;
}

function lambdaOrigin(
  id: string,
  hostname: string,
  lambdaOacId: string,
): Origin {
  return {
    Id: id,
    DomainName: hostname,
    OriginPath: "",
    OriginAccessControlId: lambdaOacId,
    CustomOriginConfig: {
      HTTPPort: 80,
      HTTPSPort: 443,
      OriginProtocolPolicy: "https-only",
      OriginSslProtocols: {
        Quantity: 1,
        Items: ["TLSv1.2"],
      },
      OriginReadTimeout: 60,
      OriginKeepaliveTimeout: 5,
    },
    CustomHeaders: {
      Quantity: 0,
      Items: [],
    },
    ConnectionAttempts: 3,
    ConnectionTimeout: 10,
  };
}

function s3Behavior(pathPattern: string, originId: string): CacheBehavior {
  return {
    PathPattern: pathPattern,
    TargetOriginId: originId,
    ViewerProtocolPolicy: "redirect-to-https",
    AllowedMethods: {
      Quantity: 2,
      Items: ["GET", "HEAD"],
      CachedMethods: { Quantity: 2, Items: ["GET", "HEAD"] },
    },
    Compress: true,
    CachePolicyId: CACHE_OPTIMIZED,
    OriginRequestPolicyId: CORS_S3_ORIGIN,
  };
}

function buildSsrDistributionConfig(opts: {
  project: string;
  bucket: string;
  region: string;
  serverFunctionHostname: string;
  imageFunctionHostname?: string;
  publicBehaviors: string[];
  s3OacId: string;
  lambdaOacId: string;
  cfFunctionArn: string;
  callerReference?: string;
  enabled?: boolean;
}): DistributionConfig {
  const originDomain =
    opts.region === "us-east-1"
      ? `${opts.bucket}.s3.amazonaws.com`
      : `${opts.bucket}.s3.${opts.region}.amazonaws.com`;

  const origins: Origin[] = [
    {
      Id: "s3-origin",
      DomainName: originDomain,
      OriginPath: "",
      OriginAccessControlId: opts.s3OacId,
      S3OriginConfig: { OriginAccessIdentity: "" },
      CustomHeaders: {
        Quantity: 0,
        Items: [],
      },
      ConnectionAttempts: 3,
      ConnectionTimeout: 10,
    },
    lambdaOrigin(
      "server-origin",
      opts.serverFunctionHostname,
      opts.lambdaOacId,
    ),
  ];
  if (opts.imageFunctionHostname) {
    origins.push(
      lambdaOrigin(
        "image-origin",
        opts.imageFunctionHostname,
        opts.lambdaOacId,
      ),
    );
  }

  const viewerFn = {
    Quantity: 1,
    Items: [
      {
        FunctionARN: opts.cfFunctionArn,
        EventType: "viewer-request" as const,
      },
    ],
  };

  const behaviors: CacheBehavior[] = [
    s3Behavior("/_next/static/*", "s3-origin"),
  ];
  for (const pattern of opts.publicBehaviors) {
    behaviors.push(s3Behavior(pattern, "s3-origin"));
  }
  if (opts.imageFunctionHostname) {
    behaviors.push({
      PathPattern: "/_next/image*",
      TargetOriginId: "image-origin",
      ViewerProtocolPolicy: "redirect-to-https",
      AllowedMethods: {
        Quantity: 2,
        Items: ["GET", "HEAD"],
        CachedMethods: { Quantity: 2, Items: ["GET", "HEAD"] },
      },
      Compress: true,
      CachePolicyId: CACHE_OPTIMIZED,
      OriginRequestPolicyId: ORIGIN_REQ_ALL_EXCEPT_HOST,
      FunctionAssociations: viewerFn,
    });
  }

  return {
    CallerReference:
      opts.callerReference ?? `aft-ssr-${opts.project}-${Date.now()}`,
    Comment: `aft Next.js SSR (OpenNext) for ${opts.project}`,
    Enabled: opts.enabled ?? true,
    DefaultRootObject: "",
    Origins: {
      Quantity: origins.length,
      Items: origins,
    },
    DefaultCacheBehavior: {
      TargetOriginId: "server-origin",
      ViewerProtocolPolicy: "redirect-to-https",
      AllowedMethods: {
        Quantity: 7,
        Items: [
          "GET",
          "HEAD",
          "OPTIONS",
          "PUT",
          "POST",
          "PATCH",
          "DELETE",
        ],
        CachedMethods: { Quantity: 2, Items: ["GET", "HEAD"] },
      },
      Compress: true,
      CachePolicyId: CACHE_DISABLED,
      OriginRequestPolicyId: ORIGIN_REQ_ALL_EXCEPT_HOST,
      FunctionAssociations: viewerFn,
    },
    CacheBehaviors: {
      Quantity: behaviors.length,
      Items: behaviors,
    },
  };
}

export async function ensureSsrDistribution(
  cf: CloudFrontClient,
  opts: {
    bucket: string;
    region: string;
    project: string;
    serverFunctionHostname: string;
    imageFunctionHostname?: string;
    publicBehaviors: string[];
    existingId?: string;
  },
): Promise<{
  id: string;
  domainName: string;
  arn: string;
  created: boolean;
  oacId: string;
  oacName: string;
  lambdaOacId: string;
  lambdaOacName: string;
  cloudFrontFunctionNames: string[];
}> {
  const s3OacName = aftOacName(opts.project);
  const lambdaOacName = aftLambdaOacName(opts.project);
  const s3OacId = await findOrCreateOac(cf, s3OacName, "s3");
  const lambdaOacId = await findOrCreateOac(cf, lambdaOacName, "lambda");
  const fnName = aftXfhFunctionName(opts.project);
  const cfFunctionArn = await ensureForwardHostFunction(cf, fnName);

  const shared = {
    project: opts.project,
    bucket: opts.bucket,
    region: opts.region,
    serverFunctionHostname: opts.serverFunctionHostname,
    imageFunctionHostname: opts.imageFunctionHostname,
    publicBehaviors: opts.publicBehaviors,
    s3OacId,
    lambdaOacId,
    cfFunctionArn,
  };

  if (opts.existingId) {
    const got = await cf.send(
      new GetDistributionConfigCommand({ Id: opts.existingId }),
    );
    const etag = got.ETag;
    const current = got.DistributionConfig;
    if (!etag || !current) {
      throw new Error(
        `Cannot load CloudFront config for ${opts.existingId}`,
      );
    }

    // Only mutate origin hostnames / OAC on the existing config so all
    // required CloudFront fields (Logging, SmoothStreaming, etc.) stay valid.
    const items = current.Origins?.Items ?? [];
    for (const origin of items) {
      if (origin.Id === "server-origin") {
        origin.DomainName = opts.serverFunctionHostname;
        origin.OriginAccessControlId = lambdaOacId;
      }
      if (origin.Id === "image-origin" && opts.imageFunctionHostname) {
        origin.DomainName = opts.imageFunctionHostname;
        origin.OriginAccessControlId = lambdaOacId;
      }
      if (origin.Id === "s3-origin") {
        origin.OriginAccessControlId = s3OacId;
      }
    }
    if (current.Origins) {
      current.Origins.Items = items;
      current.Origins.Quantity = items.length;
    }

    await cf.send(
      new UpdateDistributionCommand({
        Id: opts.existingId,
        IfMatch: etag,
        DistributionConfig: current,
      }),
    );

    const after = await cf.send(
      new GetDistributionCommand({ Id: opts.existingId }),
    );
    const dist = after.Distribution;
    if (!dist?.Id || !dist.DomainName || !dist.ARN) {
      throw new Error(`CloudFront distribution ${opts.existingId} not found`);
    }
    return {
      id: dist.Id,
      domainName: dist.DomainName,
      arn: dist.ARN,
      created: false,
      oacId: s3OacId,
      oacName: s3OacName,
      lambdaOacId,
      lambdaOacName,
      cloudFrontFunctionNames: [fnName],
    };
  }

  const created = await cf.send(
    new CreateDistributionCommand({
      DistributionConfig: buildSsrDistributionConfig(shared),
    }),
  );

  const dist = created.Distribution;
  if (!dist?.Id || !dist.DomainName || !dist.ARN) {
    throw new Error("Failed to create SSR CloudFront distribution");
  }

  return {
    id: dist.Id,
    domainName: dist.DomainName,
    arn: dist.ARN,
    created: true,
    oacId: s3OacId,
    oacName: s3OacName,
    lambdaOacId,
    lambdaOacName,
    cloudFrontFunctionNames: [fnName],
  };
}
