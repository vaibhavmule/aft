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

/** Same-origin root-absolute path (`/foo`), not protocol-relative (`//cdn…`). */
function isRootAbsolutePath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//");
}

/**
 * Make root-absolute asset refs work under /d/{depId}/ via <base href>.
 * Same object is served for production (OriginPath) — assets then load via /d/{id}/…
 * which the preview behavior routes correctly.
 *
 * Rewrites asset-loading tags, CSS url(/…), and meta content URLs — never <a href>:
 * navigation must stay root-absolute so links always resolve to the stable
 * production URL, not get trapped under whichever /d/{depId}/ happened to
 * render the page.
 */
const ASSET_TAG_RE =
  /<(script|link|img|source|video|audio|track|embed|image|use)\b[^>]*>/gi;
const ASSET_ATTR_RE = /\b(href|src|srcset|poster|data)=(["'])([^"']*)\2/gi;
const META_TAG_RE = /<meta\b[^>]*>/gi;
const META_CONTENT_RE = /\bcontent=(["'])([^"']*)\1/gi;
/** url(/path) in inline style= attrs and <style> blocks — not url(//cdn). */
const CSS_URL_RE = /url\(\s*(['"]?)(\/(?!\/)[^)'"]*)\1\s*\)/gi;
/** <style>…</style> body, captured separately so only the CSS text is rewritten. */
const STYLE_BLOCK_RE = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi;
/** style="…" attribute value on any tag. */
const STYLE_ATTR_RE = /\bstyle=(["'])([\s\S]*?)\1/gi;

function rewriteSrcset(value: string): string {
  return value
    .split(",")
    .map((part) => {
      const trimmed = part.trim();
      const [url, ...descriptor] = trimmed.split(/\s+/);
      if (url && isRootAbsolutePath(url)) {
        return [url.slice(1), ...descriptor].join(" ");
      }
      return trimmed;
    })
    .join(", ");
}

function rewriteAssetTag(tag: string): string {
  return tag.replace(
    ASSET_ATTR_RE,
    (full, attr: string, quote: string, value: string) => {
      if (attr === "srcset") {
        return `${attr}=${quote}${rewriteSrcset(value)}${quote}`;
      }
      if (isRootAbsolutePath(value)) {
        return `${attr}=${quote}${value.slice(1)}${quote}`;
      }
      return full;
    },
  );
}

function rewriteMetaTag(tag: string): string {
  return tag.replace(
    META_CONTENT_RE,
    (full, quote: string, value: string) => {
      if (isRootAbsolutePath(value)) {
        return `content=${quote}${value.slice(1)}${quote}`;
      }
      return full;
    },
  );
}

/** Rewrite url(/path) refs within a CSS text blob (never run on arbitrary HTML/JS). */
function rewriteCssText(css: string): string {
  return css.replace(
    CSS_URL_RE,
    (_full, quote: string, path: string) => `url(${quote}${path.slice(1)}${quote})`,
  );
}

/** Only touch CSS inside <style> bodies — leaves surrounding markup untouched. */
function rewriteStyleBlocks(html: string): string {
  return html.replace(
    STYLE_BLOCK_RE,
    (_full, open: string, body: string, close: string) =>
      `${open}${rewriteCssText(body)}${close}`,
  );
}

/** Only touch CSS inside style="…" attribute values, never other attributes/text. */
function rewriteStyleAttrs(html: string): string {
  return html.replace(
    STYLE_ATTR_RE,
    (_full, quote: string, value: string) => `style=${quote}${rewriteCssText(value)}${quote}`,
  );
}

export function rewriteHtmlForImmutableDeploy(
  html: string,
  deployId: string,
): string {
  const base = `/d/${deployId}/`;
  let out = html.replace(ASSET_TAG_RE, rewriteAssetTag);
  out = out.replace(META_TAG_RE, rewriteMetaTag);
  out = rewriteStyleBlocks(out);
  out = rewriteStyleAttrs(out);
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
