import pc from "picocolors";
import { detectProject } from "../detect.js";

export async function detectCommand() {
  const d = detectProject();
  console.log(pc.bold("aft detect"));
  console.log();
  console.log(`  framework   ${d.label}`);
  console.log(`  id          ${d.framework}`);
  console.log(`  out dir     ${d.outDir}/`);
  console.log(
    `  build       ${d.buildScript ? `npm run ${d.buildScript}` : "—"}`,
  );
  console.log(
    `  deployable  ${
      d.staticDeployable
        ? pc.green("yes (static → S3/CloudFront)")
        : d.framework === "next-ssr"
          ? pc.green("yes (OpenNext → Lambda + CloudFront)")
          : pc.yellow("not yet")
    }`,
  );
  if (d.note) {
    console.log();
    console.log(pc.dim(d.note));
  }
}
