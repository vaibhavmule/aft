import pc from "picocolors";
import { loadConfig, loadState } from "../config.js";
import { createAwsClients } from "../aws.js";

export async function statusCommand(opts: { profile?: string }) {
  const config = loadConfig();
  const state = loadState();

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
    console.log(`  bucket         ${state.bucket}`);
    console.log(`  distribution   ${state.distributionId ?? "—"}`);
    console.log(`  domain         ${state.domainName ?? "—"}`);
    if (state.serverFunctionName) {
      console.log(`  server lambda  ${state.serverFunctionName}`);
    }
    console.log(`  last deploy    ${state.lastDeployAt ?? "—"}`);
    if (state.domainName) {
      console.log(`  url            https://${state.domainName}`);
    }
  } else {
    console.log(pc.dim("No deployments yet — run aft deploy"));
  }

  console.log();
  try {
    const aws = await createAwsClients({
      region: config?.region,
      profile: opts.profile,
    });
    console.log("AWS CLI identity");
    console.log(`  account  ${aws.accountId}`);
    console.log(`  region   ${aws.region}`);
    if (aws.profile) console.log(`  profile  ${aws.profile}`);
  } catch (err) {
    console.log(pc.yellow("AWS credentials not available"));
    console.log(
      pc.dim(err instanceof Error ? err.message : String(err)),
    );
  }
}
