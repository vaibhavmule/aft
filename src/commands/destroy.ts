/**
 * aft destroy — tear down S3 + CloudFront (+ SSR Lambdas / Dynamo / SQS)
 */
import pc from "picocolors";
import { loadConfig, loadState } from "../config.js";
import { inventoryFromState } from "../cost.js";
import {
  assertDestroyableState,
  destroyProject,
} from "../destroy-project.js";
import { printFriendlyError } from "../errors.js";
import {
  aftIntro,
  aftLog,
  aftNote,
  aftOutro,
  aftSpinner,
} from "../term.js";

export async function destroyCommand(opts: {
  profile?: string;
  yes?: boolean;
}) {
  const cwd = process.cwd();
  const config = loadConfig(cwd);
  const state = loadState(cwd);

  const projectName = config?.name ?? cwd.split("/").pop() ?? "app";
  aftIntro(projectName, "destroy");

  try {
    assertDestroyableState(state);
  } catch (err) {
    printFriendlyError(err, "Nothing to destroy");
    aftLog.message(pc.dim("Run aft destroy from a project you deployed with aft."));
    process.exit(1);
  }

  const mode = state.mode ?? "static";
  const inventory = inventoryFromState(state)
    .map((item) => `${item.service.padEnd(11)} ${item.kind}: ${item.id}`)
    .join("\n");

  aftNote(
    [`mode  ${mode}`, inventory].filter(Boolean).join("\n"),
    "Will delete",
  );

  if (!opts.yes) {
    aftLog.warn(
      mode === "ssr"
        ? "This deletes CloudFront, S3, Lambdas, DynamoDB, and SQS for this project."
        : "This deletes the CloudFront distribution and S3 bucket.",
    );
    aftOutro(pc.dim("Re-run with --yes to confirm."));
    process.exit(1);
  }

  const spinner = aftSpinner();
  spinner.start("Destroying…");
  try {
    await destroyProject({
      cwd,
      profile: opts.profile,
      onProgress: (msg) => {
        spinner.message(msg.slice(0, 100));
      },
    });
    spinner.succeed("Destroyed hosting resources");
  } catch (err) {
    spinner.fail("Destroy failed");
    printFriendlyError(err, "Destroy failed");
    process.exit(1);
  }

  aftOutro("Project archived in local workset (aft ui)");
}
