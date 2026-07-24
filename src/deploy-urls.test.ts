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
    const html = `<!doctype html><html><head>
<meta property="og:image" content="/og.png">
<title>x</title>
<style>body{background:url('/bg.png')}</style>
</head><body>
<script src="/assets/app.js"></script>
<link href="/assets/app.css" rel="stylesheet">
<img src="/logo.png" srcset="/logo.png 1x, /logo@2x.png 2x">
<video poster="/poster.jpg" src="/clip.mp4"></video>
<div style="background:url(/hero.jpg)"></div>
<a href="https://example.com">ext</a>
<a href="/page2.html">next page</a>
</body></html>`;
    const out = rewriteHtmlForImmutableDeploy(html, "dep_abc123");
    assert.match(out, /<base href="\/d\/dep_abc123\/">/);
    assert.match(out, /src="assets\/app\.js"/);
    assert.match(out, /href="assets\/app\.css"/);
    assert.match(out, /src="logo\.png"/);
    assert.match(out, /srcset="logo\.png 1x, logo@2x\.png 2x"/);
    assert.match(out, /content="og\.png"/);
    assert.match(out, /poster="poster\.jpg"/);
    assert.match(out, /src="clip\.mp4"/);
    assert.match(out, /url\('bg\.png'\)/);
    assert.match(out, /url\(hero\.jpg\)/);
    assert.match(out, /href="https:\/\/example\.com"/);
    // Navigation links must stay root-absolute — they always point at
    // production, never get trapped under this deploy's preview base.
    assert.match(out, /<a href="\/page2\.html">/);
    // Protocol-relative CDN refs must stay untouched.
    const cdn = rewriteHtmlForImmutableDeploy(
      `<img src="//cdn.example/x.png"><div style="background:url(//cdn.example/y.png)"></div>`,
      "dep_x",
    );
    assert.match(cdn, /src="\/\/cdn\.example\/x\.png"/);
    assert.match(cdn, /url\(\/\/cdn\.example\/y\.png\)/);
  });

  it("never touches script content, even text that looks like a CSS url()", () => {
    const html = `<script>
      function fetchUrl(path) { return fetch(path); }
      fetchUrl("/api/data");
      console.log(getUrl("/x"));
    </script>`;
    const out = rewriteHtmlForImmutableDeploy(html, "dep_abc123");
    assert.match(out, /fetchUrl\("\/api\/data"\)/);
    assert.match(out, /getUrl\("\/x"\)/);
  });

  it("exports a CloudFront Function that maps /d/dep_* paths", () => {
    assert.match(DEPLOY_PREVIEW_FUNCTION_CODE, /dep_/);
    assert.match(DEPLOY_PREVIEW_FUNCTION_CODE, /\/deploys\//);
    assert.match(DEPLOY_PREVIEW_FUNCTION_CODE, /index\.html/);
  });
});
