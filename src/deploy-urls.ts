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
 *
 * Only rewrites asset-loading tags (script/link/img/source), never <a href>:
 * navigation must stay root-absolute so links always resolve to the stable
 * production URL, not get trapped under whichever /d/{depId}/ happened to
 * render the page.
 */
const ASSET_TAG_RE = /<(script|link|img|source)\b[^>]*>/gi;
const ASSET_ATTR_RE = /\b(href|src|srcset)=(["'])([^"']*)\2/gi;

function rewriteAssetTag(tag: string): string {
  return tag.replace(ASSET_ATTR_RE, (full, attr: string, quote: string, value: string) => {
    if (attr === "srcset") {
      const rewritten = value
        .split(",")
        .map((part) => {
          const trimmed = part.trim();
          const [url, ...descriptor] = trimmed.split(/\s+/);
          if (url && url.startsWith("/") && !url.startsWith("//")) {
            return [url.slice(1), ...descriptor].join(" ");
          }
          return trimmed;
        })
        .join(", ");
      return `${attr}=${quote}${rewritten}${quote}`;
    }
    if (value.startsWith("/") && !value.startsWith("//")) {
      return `${attr}=${quote}${value.slice(1)}${quote}`;
    }
    return full;
  });
}

export function rewriteHtmlForImmutableDeploy(
  html: string,
  deployId: string,
): string {
  const base = `/d/${deployId}/`;
  let out = html.replace(ASSET_TAG_RE, rewriteAssetTag);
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
