import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEPLOY_PREVIEW_FUNCTION_CODE,
  deployS3Prefix,
  previewUrl,
  productionUrl,
  rewriteHtmlForImmutableDeploy,
} from "./deploy-urls.js";

describe("deploy-urls", () => {
  it("builds prefix and URLs", () => {
    assert.equal(deployS3Prefix("dep_abc"), "deploys/dep_abc");
    assert.equal(
      productionUrl("d123.cloudfront.net"),
      "https://d123.cloudfront.net",
    );
    assert.equal(
      previewUrl("d123.cloudfront.net", "dep_abc"),
      "https://d123.cloudfront.net/d/dep_abc/",
    );
  });

  it("rewrites HTML for immutable preview", () => {
    const html = `<!doctype html><html><head><title>x</title></head><body>
<script src="/assets/app.js"></script>
<link href="/assets/app.css" rel="stylesheet">
<img src="/logo.png" srcset="/logo.png 1x, /logo@2x.png 2x">
<a href="https://example.com">ext</a>
<a href="/page2.html">next page</a>
</body></html>`;
    const out = rewriteHtmlForImmutableDeploy(html, "dep_abc123");
    assert.match(out, /<base href="\/d\/dep_abc123\/">/);
    assert.match(out, /src="assets\/app\.js"/);
    assert.match(out, /href="assets\/app\.css"/);
    assert.match(out, /src="logo\.png"/);
    assert.match(out, /srcset="logo\.png 1x, logo@2x\.png 2x"/);
    assert.match(out, /href="https:\/\/example\.com"/);
    // Navigation links must stay root-absolute — they always point at
    // production, never get trapped under this deploy's preview base.
    assert.match(out, /<a href="\/page2\.html">/);
  });

  it("exports a CloudFront Function that maps /d/dep_* paths", () => {
    assert.match(DEPLOY_PREVIEW_FUNCTION_CODE, /dep_/);
    assert.match(DEPLOY_PREVIEW_FUNCTION_CODE, /\/deploys\//);
    assert.match(DEPLOY_PREVIEW_FUNCTION_CODE, /index\.html/);
  });
});
