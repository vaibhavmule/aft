/**
 * aft — immutable deploy URLs (no custom domain required)
 *
 * Production:  https://{cf}/           → S3 OriginPath /deploys/{current}
 * Immutable:   https://{cf}/d/{depId}/ → CloudFront Function → /deploys/{depId}/
 * Rollback:    flip OriginPath to a previous depId
 *
 * Preview uses a second origin (no OriginPath) so /d/* is not double-prefixed.
 * HTML is rewritten on upload (<base> + relative assets) so Vite-style `/assets/…`
 * paths work on both production and preview.
 */
export function deployS3Prefix(deployId: string) {
  return `deploys/${deployId}`;
}

export function productionUrl(domainName: string) {
  return `https://${domainName}`;
}

export function previewUrl(domainName: string, deployId: string) {
  return `https://${domainName}/d/${deployId}/`;
}

/**
 * Make root-absolute asset refs work under /d/{depId}/ via <base href>.
 * Same object is served for production (OriginPath) — assets then load via /d/{id}/…
 * which the preview behavior routes correctly.
 */
export function rewriteHtmlForImmutableDeploy(
  html: string,
  deployId: string,
): string {
  const base = `/d/${deployId}/`;
  // Root-absolute same-origin refs → relative so <base> applies
  let out = html.replace(
    /\b(href|src)=["']\/(?!\/)([^"']*)["']/gi,
    (_m, attr: string, path: string) => `${attr}="${path}"`,
  );
  if (!/<base\s/i.test(out)) {
    if (/<head[^>]*>/i.test(out)) {
      out = out.replace(/<head([^>]*)>/i, `<head$1>\n    <base href="${base}">`);
    } else {
      out = `<head><base href="${base}"></head>\n` + out;
    }
  }
  return out;
}

/**
 * CloudFront Function (viewer-request) for /d/{depId}/* previews.
 * Extensionless paths serve that deploy's index.html (SPA-friendly).
 */
export const DEPLOY_PREVIEW_FUNCTION_CODE = `
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var m = uri.match(/^\\/d\\/(dep_[a-z0-9]+)(?:\\/(.*))?$/);
  if (!m) return request;
  var id = m[1];
  var rest = m[2] || "";
  if (!rest || rest.endsWith("/") || !/\\.[a-zA-Z0-9]+$/.test(rest)) {
    request.uri = "/deploys/" + id + "/index.html";
  } else {
    request.uri = "/deploys/" + id + "/" + rest;
  }
  return request;
}
`.trim();
