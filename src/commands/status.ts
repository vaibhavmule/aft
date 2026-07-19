import {
  dbPath,
  getProjectByPath,
  listDeployments,
  migrateStateIfNeeded,
} from "../db.js";
import { detectProject } from "../detect.js";
import { createAwsClients } from "../aws.js";
import { loadConfig, loadState } from "../config.js";
import pc from "picocolors";

export async function statusCommand(opts: { profile?: string }) {
  const cwd = process.cwd();
  const config = loadConfig(cwd);
  const state = loadState(cwd);
  const detected = detectProject(cwd);

  console.log(pc.bold("aft status"));
  console.log();

  if (config) {
    console.log("Config (aft.json)");
    console.log(`  name    ${config.name}`);
    console.log(`  dir     ${config.dir}`);
    console.log(`  region  ${config.region}`);
    console.log(`  spa     ${config.spa !== false}`);
  } else {
    console.log(pc.dim("No aft.json — run aft init"));
  }

  console.log();

  if (state) {
    console.log("State (.aft/state.json)");
    console.log(`  mode           ${state.mode ?? "static"}`);
    if (state.projectId) console.log(`  project id     ${state.projectId}`);
    console.log(`  bucket         ${state.bucket}`);
    console.log(`  distribution   ${state.distributionId ?? "—"}`);
    console.log(`  domain         ${state.domainName ?? "—"}`);
    if (state.serverFunctionName) {
      console.log(`  server lambda  ${state.serverFunctionName}`);
    }
    console.log(`  last deploy    ${state.lastDeployAt ?? "—"}`);
    if (state.currentDeployId) {
      console.log(`  current deploy ${state.currentDeployId}`);
    }
    if (state.currentByEnv && Object.keys(state.currentByEnv).length) {
      console.log("  environments");
      for (const [env, id] of Object.entries(state.currentByEnv)) {
        const alias =
          state.domainName && env === "production"
            ? `https://${state.domainName}`
            : state.domainName
              ? `https://${state.domainName}/e/${env}/`
              : "";
        console.log(`    ${env.padEnd(12)} ${id}${alias ? `  ${alias}` : ""}`);
      }
    }
    if (state.domainName) {
      console.log(`  url            https://${state.domainName}`);
      if (state.currentDeployId) {
        console.log(
          `  immutable      https://${state.domainName}/d/${state.currentDeployId}/`,
        );
      }
    }

    // Keep workset in sync when viewing status
    const row = migrateStateIfNeeded({
      path: cwd,
      name: config?.name ?? cwd.split("/").pop() ?? "app",
      region: state.region,
      framework: detected.framework,
      bucket: state.bucket || undefined,
      distributionId: state.distributionId,
      domain: state.domainName,
      projectId: state.projectId,
    });
    const deploys = listDeployments(row.id);
    if (deploys[0]) {
      console.log();
      console.log("Latest workset deploy");
      console.log(`  deploy id      ${deploys[0].id}`);
      if (deploys[0].preview_url) {
        console.log(`  preview        ${deploys[0].preview_url}`);
      }
      if (deploys[0].estimated_cost_usd != null) {
        console.log(
          `  est. cost      ~$${deploys[0].estimated_cost_usd.toFixed(2)}/mo`,
        );
      }
      const versioned = deploys.filter((d) => d.s3_prefix).length;
      if (versioned > 1) {
        console.log(pc.dim(`  rollback       aft rollback <deployId> (${versioned} versions)`));
      }
    }
  } else {
    const existing = getProjectByPath(cwd);
    if (existing) {
      console.log("Workset project");
      console.log(`  id       ${existing.id}`);
      console.log(`  domain   ${existing.domain ?? "—"}`);
    } else {
      console.log(pc.dim("No deployments yet — run aft deploy"));
    }
  }

  console.log();
  console.log(`Local DB  ${dbPath()}`);
  console.log(pc.dim("Dashboard: aft ui"));

  console.log();
  try {
    const aws = await createAwsClients({
      region: config?.region ?? state?.region,
      profile: opts.profile,
    });
    console.log("AWS CLI identity");
    console.log(`  account  ${aws.accountId}`);
    console.log(`  region   ${aws.region}`);
    if (aws.profile) console.log(`  profile  ${aws.profile}`);
  } catch (err) {
    console.log(pc.yellow("AWS credentials not available"));
    console.log(pc.dim(err instanceof Error ? err.message : String(err)));
  }
}
