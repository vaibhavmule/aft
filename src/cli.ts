#!/usr/bin/env node
/**
 * aft CLI entrypoint
 *
 * Open-source deploy tool: frontends → S3 + CloudFront in the user's AWS
 * account, authenticated via existing AWS CLI credentials.
 */
import { Command } from "commander";
import { deployCommand } from "./commands/deploy.js";
import { detectCommand } from "./commands/detect.js";
import { initCommand } from "./commands/init.js";
import { statusCommand } from "./commands/status.js";

const program = new Command();

program
  .name("aft")
  .description(
    "Open source: better Amplify + Vercel DX — deploy frontends to your AWS account (AWS CLI credentials).",
  )
  .version("0.1.0");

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
  .description(
    "Build (if needed) → S3 + CloudFront (Next.js SSR via OpenNext/Lambda)",
  )
  .option("-d, --dir <dir>", "Directory to deploy (overrides aft.json)")
  .option("-p, --profile <profile>", "AWS CLI profile (same as AWS_PROFILE)")
  .option("-r, --region <region>", "AWS region")
  .option("--build", "Force run build before deploy")
  .option("--skip-build", "Upload existing output folder only")
  .option("--no-invalidate", "Skip CloudFront invalidation")
  .option("--dry-run", "Show what would happen without uploading")
  .action(deployCommand);

program
  .command("status")
  .description("Show current deployment state")
  .option("-p, --profile <profile>", "AWS CLI profile")
  .action(statusCommand);

program.parse();
