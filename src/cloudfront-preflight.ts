/**
 * aft — CloudFront create-access preflight
 *
 * New AWS accounts often cannot CreateDistribution until Support verifies them.
 * We probe with a disabled throwaway distribution BEFORE creating S3 / Lambda
 * so deploys fail fast with no orphan storage.
 *
 * Successful probes are remembered per account in ~/.aft/capabilities.json.
 * The probe distribution is deleted in the background (does not block deploy).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CreateDistributionCommand,
  DeleteDistributionCommand,
  GetDistributionCommand,
  GetDistributionConfigCommand,
  type CloudFrontClient,
} from "@aws-sdk/client-cloudfront";
import { aftHomeDir } from "./aft-home.js";
import { awsErrorMessage } from "./errors.js";

type CapsFile = {
  accounts: Record<
    string,
    {
      cloudFrontCreate?: boolean;
      checkedAt?: string;
    }
  >;
};

const PROBE_COMMENT = "aft-cdn-access-check";

function capsPath() {
  return join(aftHomeDir(), "capabilities.json");
}

function loadCaps(): CapsFile {
  const path = capsPath();
  if (!existsSync(path)) return { accounts: {} };
  try {
    return JSON.parse(readFileSync(path, "utf8")) as CapsFile;
  } catch {
    return { accounts: {} };
  }
}

function saveCloudFrontOk(accountId: string) {
  const dir = aftHomeDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const caps = loadCaps();
  caps.accounts[accountId] = {
    cloudFrontCreate: true,
    checkedAt: new Date().toISOString(),
  };
  writeFileSync(capsPath(), JSON.stringify(caps, null, 2) + "\n");
}

export function isCloudFrontVerificationError(err: unknown): boolean {
  const m = awsErrorMessage(err).toLowerCase();
  return (
    m.includes("must be verified") &&
    (m.includes("cloudfront") || m.includes("new cloudfront"))
  );
}

/**
 * Throws if this account cannot create CloudFront distributions.
 * No-ops on later deploys once we've confirmed access (cached).
 */
export async function assertCloudFrontCreateAccess(
  cf: CloudFrontClient,
  accountId: string,
): Promise<void> {
  const caps = loadCaps();
  if (caps.accounts[accountId]?.cloudFrontCreate === true) return;

  const callerRef = `aft-cdn-check-${accountId}-${Date.now()}`;

  const created = await cf.send(
    new CreateDistributionCommand({
      DistributionConfig: {
        CallerReference: callerRef,
        Comment: PROBE_COMMENT,
        Enabled: false,
        Origins: {
          Quantity: 1,
          Items: [
            {
              Id: "aft-probe",
              DomainName: "aft-cdn-check.invalid",
              CustomOriginConfig: {
                HTTPPort: 80,
                HTTPSPort: 443,
                OriginProtocolPolicy: "http-only",
              },
            },
          ],
        },
        DefaultCacheBehavior: {
          TargetOriginId: "aft-probe",
          ViewerProtocolPolicy: "redirect-to-https",
          TrustedSigners: { Enabled: false, Quantity: 0 },
          ForwardedValues: {
            QueryString: false,
            Cookies: { Forward: "none" },
          },
          MinTTL: 0,
        },
      },
    }),
  );

  const id = created.Distribution?.Id;
  saveCloudFrontOk(accountId);

  // Don't block deploy — tear down the disabled probe when AWS finishes creating it.
  if (id) {
    void cleanupProbeDistribution(cf, id).catch(() => {
      /* best-effort */
    });
  }
}

/** setTimeout that never keeps the CLI process alive on its own (best-effort background work). */
function sleepUnref(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

async function cleanupProbeDistribution(
  cf: CloudFrontClient,
  distributionId: string,
) {
  const deadline = Date.now() + 20 * 60_000;
  while (Date.now() < deadline) {
    const got = await cf.send(
      new GetDistributionCommand({ Id: distributionId }),
    );
    if (got.Distribution?.Status === "Deployed") break;
    await sleepUnref(15_000);
  }

  const cfg = await cf.send(
    new GetDistributionConfigCommand({ Id: distributionId }),
  );
  const etag = cfg.ETag;
  if (!etag) return;
  // Already created Enabled: false — safe to delete once Deployed.
  await cf.send(
    new DeleteDistributionCommand({ Id: distributionId, IfMatch: etag }),
  );
}
