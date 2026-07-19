/**
 * aft — named deploy environments (production, staging, dev, …)
 *
 * production → https://{cf}/           (OriginPath on s3-origin)
 * other envs → https://{cf}/e/{env}/   (per-env origin + strip function)
 * every deploy still keeps https://{cf}/d/{depId}/
 */
export const DEFAULT_ENV = "production";

/** Normalize user input to a safe env slug. */
export function normalizeEnv(raw: string | undefined | null): string {
  const s = (raw ?? DEFAULT_ENV).trim().toLowerCase();
  const cleaned = s
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!cleaned) {
    throw new Error("Environment name is empty after normalizing.");
  }
  if (cleaned.length > 32) {
    throw new Error("Environment name must be ≤ 32 characters.");
  }
  if (!/^[a-z][a-z0-9-]*$/.test(cleaned)) {
    throw new Error(
      `Invalid environment "${raw}". Use letters, numbers, hyphens (e.g. staging, dev).`,
    );
  }
  return cleaned;
}

export function isProductionEnv(env: string) {
  return env === DEFAULT_ENV;
}

export function envOriginId(env: string) {
  return isProductionEnv(env) ? "s3-origin" : `s3-origin-env-${env}`;
}

export function envPathPattern(env: string) {
  return `e/${env}*`;
}

export function environmentUrl(domainName: string, env: string) {
  if (isProductionEnv(env)) return `https://${domainName}`;
  return `https://${domainName}/e/${env}/`;
}

/**
 * CloudFront Function: strip /e/{env} so OriginPath /deploys/{depId} works.
 * SPA: extensionless → /index.html
 */
export const ENV_ALIAS_FUNCTION_CODE = `
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var m = uri.match(/^\\/e\\/([a-z][a-z0-9-]*)(?:\\/(.*))?$/);
  if (!m) return request;
  var rest = m[2] || "";
  if (!rest || rest.endsWith("/") || !/\\.[a-zA-Z0-9]+$/.test(rest)) {
    request.uri = "/index.html";
  } else {
    request.uri = "/" + rest;
  }
  return request;
}
`.trim();
