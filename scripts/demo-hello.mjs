/**
 * Hello World workflow — no AWS required.
 * Run from repo root: npm run demo
 *
 * Exercises the same path a first-time user takes before CloudFront unlock:
 *   examples/hello → detect → deploy --dry-run
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const hello = join(root, "examples", "hello");
const aftBin = join(root, "src", "bin.ts");

function run(label, args) {
  console.log(`\n── ${label} ──\n`);
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", aftBin, ...args],
    {
      cwd: hello,
      encoding: "utf8",
      env: { ...process.env, NODE_NO_WARNINGS: "1" },
      stdio: "inherit",
    },
  );
  if (r.status !== 0) {
    process.exit(r.status ?? 1);
  }
}

console.log(`aft Hello World (mock / dry-run) — cwd: examples/hello`);
console.log(`No AWS credentials required.\n`);

run("aft detect", ["detect"]);
run("aft deploy --dry-run", ["deploy", "--dry-run"]);

console.log(`
── next (when CloudFront is unlocked) ──

  cd examples/hello
  aft deploy --profile aft
  aft ui

  → https://{distribution}.cloudfront.net
  → https://{distribution}.cloudfront.net/d/{depId}/

See docs/demo.md and LAUNCH.md.
`);
