/**
 * aft — S3 helpers
 *
 * Private buckets only. Public access stays blocked; CloudFront reads
 * via Origin Access Control (OAC) + bucket policy — same pattern AWS
 * recommends instead of legacy OAI or public buckets.
 */
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  PutPublicAccessBlockCommand,
  PutObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
  DeleteBucketCommand,
  DeleteBucketPolicyCommand,
} from "@aws-sdk/client-s3";
import { createReadStream, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { lookup } from "mime-types";
import type { S3Client } from "@aws-sdk/client-s3";
import { rewriteHtmlForImmutableDeploy } from "./deploy-urls.js";

/** Stable, globally unique-ish bucket name within S3's 63-char limit. */
export function bucketName(project: string, accountId: string) {
  const safe = project
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `aft-${safe}-${accountId}`.slice(0, 63);
}

/**
 * True only for "bucket doesn't exist".
 * Matches HTTP 404 / known AWS codes — never free-form message text
 * (e.g. "endpoint not found") and never 403 AccessDenied.
 */
export function isBucketNotFoundError(err: unknown): boolean {
  const e = err as {
    name?: string;
    Code?: string;
    code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  const status = e?.$metadata?.httpStatusCode;
  if (status === 404) return true;
  if (status !== undefined) return false;

  const code = String(e?.name ?? e?.Code ?? e?.code ?? "");
  return /^(NotFound|NoSuchBucket|ResourceNotFoundException|404)$/i.test(code);
}

/**
 * Create the bucket if missing. Always enforces Block Public Access.
 * @returns true if the bucket was newly created
 */
export async function ensureBucket(
  s3: S3Client,
  bucket: string,
  region: string,
) {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
    return false;
  } catch (err) {
    if (!isBucketNotFoundError(err)) throw err;
    // Does not exist — try create below.
  }

  // us-east-1 is the only region that omits LocationConstraint.
  await s3.send(
    new CreateBucketCommand({
      Bucket: bucket,
      ...(region === "us-east-1"
        ? {}
        : {
            CreateBucketConfiguration: {
              LocationConstraint: region as never,
            },
          }),
    }),
  );

  await s3.send(
    new PutPublicAccessBlockCommand({
      Bucket: bucket,
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        IgnorePublicAcls: true,
        BlockPublicPolicy: true,
        RestrictPublicBuckets: true,
      },
    }),
  );

  return true;
}

/**
 * Allow only this CloudFront distribution to GetObject (OAC condition).
 * Safe with Block Public Access enabled.
 */
export async function putBucketPolicyForOac(
  s3: S3Client,
  bucket: string,
  distributionArn: string,
) {
  const policy = {
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "AllowCloudFrontServicePrincipal",
        Effect: "Allow",
        Principal: { Service: "cloudfront.amazonaws.com" },
        Action: "s3:GetObject",
        Resource: `arn:aws:s3:::${bucket}/*`,
        Condition: {
          StringEquals: {
            "AWS:SourceArn": distributionArn,
          },
        },
      },
    ],
  };

  await s3.send(
    new PutBucketPolicyCommand({
      Bucket: bucket,
      Policy: JSON.stringify(policy),
    }),
  );
}

/** Skip local junk that must never land in the bucket. */
const SKIP_NAMES = new Set([
  ".DS_Store",
  ".git",
  ".aft",
  "node_modules",
  "aft.json",
]);

function shouldSkipEntry(entry: string) {
  if (SKIP_NAMES.has(entry)) return true;
  // Never upload secrets / env files
  if (entry === ".env" || entry.startsWith(".env.")) return true;
  return false;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (shouldSkipEntry(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function contentTypeFor(file: string) {
  return lookup(extname(file)) || "application/octet-stream";
}

/** HTML always revalidated; content-hashed assets cached long-term. */
function cacheControlFor(file: string) {
  const base = file.split("/").pop() ?? file;
  if (base === "index.html" || base.endsWith(".html")) {
    return "public, max-age=0, must-revalidate";
  }
  if (/\.[a-f0-9]{8,}\./i.test(base)) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=86400";
}

/**
 * OpenNext asset cache headers:
 * - `/_next/*` hashed → immutable
 * - public/ copies → CDN-long, browser revalidate
 */
function openNextAssetCacheControl(key: string) {
  if (key.startsWith("_next/")) {
    return "public,max-age=31536000,immutable";
  }
  return "public,max-age=0,s-maxage=31536000,must-revalidate";
}

/** Upload a local directory to the bucket (MVP: put only, no remote deletes). */
export async function syncDirectory(
  s3: S3Client,
  bucket: string,
  localDir: string,
  onProgress?: (msg: string) => void,
  opts?: {
    keyPrefix?: string;
    /** Use OpenNext asset Cache-Control rules */
    openNextAssets?: boolean;
    /** Skip Cache-Control (e.g. ISR cache seed — not public CDN content) */
    noCacheControl?: boolean;
    /** Rewrite HTML for /d/{depId}/ immutable preview URLs */
    immutableDeployId?: string;
  },
) {
  const files = walkFiles(localDir);
  let uploaded = 0;
  let bytes = 0;
  const prefix = opts?.keyPrefix
    ? opts.keyPrefix.replace(/^\//, "").replace(/\/?$/, "/")
    : "";

  for (const file of files) {
    const rel = relative(localDir, file).split("\\").join("/");
    const key = `${prefix}${rel}`;
    onProgress?.(`upload ${key}`);

    const isHtml =
      Boolean(opts?.immutableDeployId) &&
      (rel.endsWith(".html") || rel.endsWith(".htm"));
    let body: ReturnType<typeof createReadStream> | Buffer = createReadStream(
      file,
    );
    let size = statSync(file).size;
    if (isHtml && opts?.immutableDeployId) {
      const rewritten = rewriteHtmlForImmutableDeploy(
        readFileSync(file, "utf8"),
        opts.immutableDeployId,
      );
      body = Buffer.from(rewritten, "utf8");
      size = body.length;
    }
    bytes += size;

    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentTypeFor(file),
        ...(opts?.noCacheControl
          ? {}
          : {
              CacheControl: opts?.openNextAssets
                ? openNextAssetCacheControl(rel)
                : cacheControlFor(key),
            }),
      }),
    );
    uploaded++;
  }

  return { uploaded, files: files.length, bytes };
}

/** Delete all objects (used for teardown / preview cleanup). */
export async function emptyBucketPrefix(s3: S3Client, bucket: string) {
  let token: string | undefined;
  do {
    const listed = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        ContinuationToken: token,
      }),
    );
    const keys = (listed.Contents ?? []).map((o) => ({ Key: o.Key! }));
    if (keys.length) {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: keys },
        }),
      );
    }
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);
}

/** Empty then delete a private aft bucket. */
export async function deleteBucket(s3: S3Client, bucket: string) {
  await emptyBucketPrefix(s3, bucket);
  try {
    await s3.send(new DeleteBucketPolicyCommand({ Bucket: bucket }));
  } catch {
    // policy may already be gone
  }
  await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
}
