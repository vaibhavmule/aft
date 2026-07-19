/**
 * aft destroy — tear down stack with live before/after verification
 */
import pc from "picocolors";
import { loadConfig, loadState } from "../config.js";
import {
  assertDestroyableState,
  destroyProject,
  previewDestroy,
} from "../destroy-project.js";
import { formatLiveChecks, remainingLive } from "../destroy-verify.js";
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
    aftLog.message(
      pc.dim("Run aft destroy from a project you deployed with aft."),
    );
    process.exit(1);
  }

  const probe = aftSpinner();
  probe.start("Checking live AWS inventory…");
  let preview;
  try {
    preview = await previewDestroy({ cwd, profile: opts.profile });
    probe.succeed(
      `AWS account ${preview.accountId} · ${preview.presentCount} resource(s) present`,
    );
  } catch (err) {
    probe.fail("Could not probe AWS");
    printFriendlyError(err);
    process.exit(1);
  }

  aftNote(
    [
      `mode     ${preview.mode}`,
      `account  ${preview.accountId}`,
      "",
      formatLiveChecks(preview.before),
    ].join("\n"),
    "Before (live)",
  );

  if (!opts.yes) {
    aftLog.warn(
      "Re-run with --yes to delete PRESENT resources, then re-check AWS so inventory is empty.",
    );
    aftOutro(pc.dim("Nothing deleted yet."));
    process.exit(1);
  }

  if (preview.presentCount === 0) {
    aftNote(
      "Nothing present in AWS for this stack — will clear local state only.",
      "Already clean",
    );
  }

  const spinner = aftSpinner();
  spinner.start("Destroying…");
  try {
    const result = await destroyProject({
      cwd,
      profile: opts.profile,
      onProgress: (msg) => {
        spinner.message(msg.slice(0, 100));
      },
    });

    if (!result.verifiedClean) {
      spinner.fail("Destroy incomplete — resources still in AWS");
      aftNote(formatLiveChecks(result.after), "After (still present)");
      aftNote(
        remainingLive(result.after)
          .map((r) => `${r.service} ${r.kind}: ${r.id}`)
          .join("\n"),
        "Fix / retry",
      );
      aftLog.warn(
        "Local state NOT cleared — re-run aft destroy --yes after fixing.",
      );
      process.exit(1);
    }

    spinner.succeed(
      `Verified clean · ${result.deleted.length} delete op(s) · account ${result.accountId}`,
    );
    aftNote(formatLiveChecks(result.after), "After (live)");
    if (result.deleted.length) {
      aftNote(result.deleted.join("\n"), "Removed");
    }
    aftOutro(
      "Stack gone from AWS (no hosting charge for these resources). Project archived in aft ui.",
    );
  } catch (err) {
    spinner.fail("Destroy failed");
    printFriendlyError(err, "Destroy failed");
    process.exit(1);
  }
}
