import pc from "picocolors";
import { basename } from "node:path";
import { loadConfig, saveConfig } from "../config.js";
import { detectProject } from "../detect.js";

/** Write aft.json from framework detection (Amplify-style zero-config start). */
export async function initCommand(opts: {
  name?: string;
  dir?: string;
  region: string;
}) {
  const existing = loadConfig();
  if (existing) {
    console.log(pc.yellow("aft.json already exists:"));
    console.log(JSON.stringify(existing, null, 2));
    return;
  }

  const detected = detectProject();
  const name = opts.name ?? basename(process.cwd());
  const dir = opts.dir ?? detected.outDir;

  const config = {
    name,
    dir,
    region: opts.region,
    spa: detected.framework !== "next-ssr",
    build: Boolean(detected.buildScript),
    framework: detected.framework,
  };

  saveConfig(config);

  console.log(pc.green("Created aft.json"));
  console.log();
  console.log(`  detected  ${pc.bold(detected.label)}`);
  console.log(`  out dir   ${dir}/`);
  if (detected.buildScript) {
    console.log(`  build     npm run ${detected.buildScript}`);
  }
  if (detected.note) {
    console.log(pc.dim(`  note      ${detected.note}`));
  }
  if (detected.framework === "next-ssr") {
    console.log();
    console.log(
      pc.dim(
        "Next.js SSR: aft deploy will run OpenNext and provision Lambda + CloudFront.",
      ),
    );
  } else if (!detected.staticDeployable) {
    console.log();
    console.log(pc.yellow("This project needs more than static hosting today."));
    console.log(pc.dim(detected.note ?? ""));
  }
  console.log();
  console.log("Uses your existing AWS CLI credentials:");
  console.log(`  ${pc.dim("aws sts get-caller-identity")}`);
  console.log(`  ${pc.dim("aft deploy --profile my-profile")}`);
  console.log();
  console.log(`Next: ${pc.cyan("aft deploy")}`);
}
