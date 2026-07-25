/**
 * Seed a disposable workset so `aft ui` can be screenshotted without a live deploy.
 *
 *   AFT_HOME=/tmp/aft-demo-ui node --import tsx scripts/seed-demo-workset.ts
 *   AFT_HOME=/tmp/aft-demo-ui npm run aft -- ui --port 8787 --no-open
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resetDbCacheForTests, upsertProject, recordDeployment } from "../src/db.js";

const home = process.env.AFT_HOME?.trim() || join(tmpdir(), "aft-demo-ui");
process.env.AFT_HOME = home;
mkdirSync(home, { recursive: true });
resetDbCacheForTests();

const helloPath = join(process.cwd(), "examples", "hello");

const project = upsertProject({
  id: "proj_demohello01",
  name: "aft-hello",
  path: helloPath,
  region: "us-east-1",
  framework: "Static HTML",
  bucket: "aft-aft-hello-123456789012",
  distributionId: "EDEMOCLOUDFRONT1",
  domain: "d111111abcdef8.cloudfront.net",
});

const summary = {
  framework: "Static HTML",
  mode: "static" as const,
  assets: {
    all: 1,
    html: 1,
    js: 0,
    css: 0,
    image: 0,
    font: 0,
    misc: 0,
    bytes: 1542,
  },
  functions: [] as { name: string; role: string; runtime: string }[],
  isr: [] as { kind: string; id: string }[],
  envVarCount: 0,
  createdAt: new Date().toISOString(),
};

recordDeployment({
  projectId: project.id,
  id: "dep_demo0001abc",
  status: "success",
  url: "https://d111111abcdef8.cloudfront.net",
  previewUrl: "https://d111111abcdef8.cloudfront.net/d/dep_demo0001abc/",
  s3Prefix: "deploys/dep_demo0001abc",
  isCurrent: true,
  environment: "production",
  bytesUploaded: 1542,
  durationMs: 12_400,
  estimatedCostUsd: 0.42,
  summary,
});

recordDeployment({
  projectId: project.id,
  id: "dep_demo0002def",
  status: "success",
  url: "https://d111111abcdef8.cloudfront.net/e/staging/",
  previewUrl: "https://d111111abcdef8.cloudfront.net/d/dep_demo0002def/",
  s3Prefix: "deploys/dep_demo0002def",
  isCurrent: true,
  environment: "staging",
  bytesUploaded: 1542,
  durationMs: 9_800,
  estimatedCostUsd: 0.42,
  summary: { ...summary, createdAt: new Date().toISOString() },
});

console.log(`Seeded demo workset at ${home}`);
console.log(`Project ${project.id} · ${project.name}`);
console.log(`\nStart UI:\n  AFT_HOME=${home} npm run aft -- ui --port 8787 --no-open\n`);
