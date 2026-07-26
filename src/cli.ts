#!/usr/bin/env node
/**
 * aft CLI (loaded via bin.ts so SQLite ExperimentalWarning can be filtered first)
 *
 * Open-source deploy tool: frontends → S3 + CloudFront in the user's AWS
 * account, authenticated via existing AWS CLI credentials.
 * Local workset: ~/.aft/aft.sqlite + `aft ui`
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { deployCommand } from "./commands/deploy.js";
import { destroyCommand } from "./commands/destroy.js";
import { detectCommand } from "./commands/detect.js";
import { initCommand } from "./commands/init.js";
import { rollbackCommand } from "./commands/rollback.js";
import { statusCommand } from "./commands/status.js";
import { uiCommand } from "./commands/ui.js";

function packageVersion(): string {
  try {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const pkg = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const program = new Command();

program
  .name("aft")
  .description(
    "Deploy frontends to your AWS account (uses your AWS CLI login).",
  )
  .version(packageVersion());

program
  .command("init")
  .description("Detect framework and create aft.json")
  .option("-n, --name <name>", "Project name")
  .option("-d, --dir <dir>", "Build output directory (auto-detected if omitted)")
  .option("-r, --region <region>", "AWS region", "us-east-1")
  .action(initCommand);

program
  .command("detect")
  .description("Show detected framework (React, Vite, Next.js, static HTML, …)")
  .action(detectCommand);

program
  .command("deploy")
  .description("Deploy this app to your AWS account (or Cloudflare Pages)")
  .option("-d, --dir <dir>", "Directory to deploy (overrides aft.json)")
  .option("-p, --profile <profile>", "AWS CLI profile (same as AWS_PROFILE)")
  .option("-r, --region <region>", "AWS region")
  .option(
    "--provider <name>",
    "Cloud provider: aws or cloudflare (default: aft.json provider, else aws)",
  )
  .option(
    "--account-id <id>",
    "Cloudflare account id (or set CLOUDFLARE_ACCOUNT_ID)",
  )
  .option(
    "--domain <hostname>",
    "Custom domain to attach (Cloudflare Pages, e.g. aft.page)",
  )
  .option("--build", "Force run build before deploy")
  .option("--skip-build", "Upload existing output folder only")
  .option("--no-invalidate", "Skip CloudFront invalidation")
  .option("--dry-run", "Show what would happen without AWS or uploading")
  .option(
    "-e, --env <name>",
    "Deploy environment (production, staging, dev, …)",
    "production",
  )
  .action(deployCommand);

program
  .command("destroy")
  .description("Delete this project's AWS resources")
  .option("-p, --profile <profile>", "AWS CLI profile")
  .option("-y, --yes", "Confirm destruction")
  .action(destroyCommand);

program
  .command("rollback")
  .description("Point an environment URL at a previous deploy (default: production)")
  .argument("[deployId]", "Deploy id (dep_…); omit to list")
  .option("-p, --profile <profile>", "AWS CLI profile")
  .option("-e, --env <name>", "Environment to update", "production")
  .option("-l, --list", "List versioned deploys")
  .option("--no-invalidate", "Skip CloudFront invalidation")
  .action((deployId: string | undefined, opts) =>
    rollbackCommand({ ...opts, deployId }),
  );

program
  .command("status")
  .description("Show current deployment state + workset IDs")
  .option("-p, --profile <profile>", "AWS CLI profile")
  .action(statusCommand);

program
  .command("ui")
  .description("Open local workset dashboard (localhost)")
  .option("--port <port>", "Port", "8787")
  .option("--no-open", "Do not open the browser")
  .action(uiCommand);

program.parse();
