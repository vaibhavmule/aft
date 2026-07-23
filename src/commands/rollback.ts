/**
 * aft rollback — point an environment URL at a previous immutable deploy
 */
import pc from "picocolors";
import { createAwsClients } from "../aws.js";
import { loadConfig, loadState } from "../config.js";
import { getProjectByPath, listDeployments } from "../db.js";
import {
  DEFAULT_ENV,
  environmentUrl,
  normalizeEnv,
} from "../environments.js";
import { printFriendlyError } from "../errors.js";
import { promoteDeploy } from "../promote.js";
import {
  aftIntro,
  aftNote,
  aftOutro,
  aftSpinner,
} from "../term.js";

export async function rollbackCommand(opts: {
  deployId?: string;
  profile?: string;
  list?: boolean;
  invalidate?: boolean;
  env?: string;
}) {
  const cwd = process.cwd();
  const config = loadConfig(cwd);
  const state = loadState(cwd);
  const projectName = config?.name ?? cwd.split("/").pop() ?? "app";

  let env: string;
  try {
    env = normalizeEnv(opts.env);
  } catch (err) {
    printFriendlyError(err, "Invalid --env");
    process.exit(1);
  }

  aftIntro(projectName, `rollback · ${env}`);

  if (!state?.distributionId) {
    printFriendlyError(
      new Error("No .aft/state.json — deploy this project first."),
      "Nothing to roll back",
    );
    process.exit(1);
  }

  if (state.mode === "ssr") {
    printFriendlyError(
      new Error(
        "SSR (OpenNext) rollback is not supported yet. Unique URLs + rollback work for static / SPA.",
      ),
      "Not available for SSR",
    );
    process.exit(1);
  }

  const projectId = state.projectId ?? getProjectByPath(cwd)?.id;
  const deploys = projectId ? listDeployments(projectId) : [];
  const versioned = deploys.filter(
    (d) => d.status === "success" && (d.s3_prefix || d.preview_url),
  );
  const currentByEnv = { ...(state.currentByEnv ?? {}) };
  if (state.currentDeployId && !currentByEnv[DEFAULT_ENV]) {
    currentByEnv[DEFAULT_ENV] = state.currentDeployId;
  }

  if (opts.list || !opts.deployId) {
    if (versioned.length === 0) {
      aftNote(
        "No versioned deploys yet. Run aft deploy once — each deploy gets a unique /d/{id}/ URL.",
        "History",
      );
      process.exit(opts.list ? 0 : 1);
    }
    const lines = versioned.map((d) => {
      const dEnv = d.environment || DEFAULT_ENV;
      const current =
        d.is_current || d.id === currentByEnv[dEnv] ? "  ← live" : "";
      const when = new Date(d.created_at).toLocaleString();
      const preview = d.preview_url ?? "";
      return `${d.id}  [${dEnv}]  ${when}${current}\n         ${preview}`;
    });
    aftNote(lines.join("\n"), "Deploys");
    if (opts.list && !opts.deployId) {
      aftOutro("Listed");
      return;
    }
    if (!opts.deployId) {
      aftOutro(pc.dim(`Usage: aft rollback <deployId> --env ${env}`));
      process.exit(1);
    }
  }

  const deployId = opts.deployId!;
  if (deployId === currentByEnv[env]) {
    aftNote(
      [
        `${env} is already on ${deployId}`,
        state.domainName ? environmentUrl(state.domainName, env) : "",
      ]
        .filter(Boolean)
        .join("\n"),
      "Already live",
    );
    aftOutro("No change");
    return;
  }

  if (!projectId) {
    printFriendlyError(
      new Error("Project not in workset — run aft deploy once to register it."),
      "Missing project",
    );
    process.exit(1);
  }

  const login = aftSpinner();
  login.start("Checking AWS login…");
  let aws;
  try {
    aws = await createAwsClients({
      region: state.region,
      profile: opts.profile,
    });
    login.succeed(`AWS ready · ${aws.accountId}`);
  } catch (err) {
    login.fail("AWS login failed");
    printFriendlyError(err, "Could not use AWS credentials");
    process.exit(1);
  }

  const spin = aftSpinner();
  spin.start(`Pointing ${env} at ${deployId}…`);
  try {
    const result = await promoteDeploy({
      cf: aws.cloudfront,
      state,
      projectId,
      projectName,
      deployId,
      env,
      cwd,
      invalidate: opts.invalidate,
      accountId: aws.accountId,
    });
    spin.succeed(`${env} updated`);
    aftNote(
      [
        pc.bold(pc.cyan(result.envUrl)),
        `env ${result.env} → ${result.deployId}`,
        result.previousDeployId ? `was ${result.previousDeployId}` : "",
        result.previewUrl ? `immutable ${result.previewUrl}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      "Live",
    );
    aftOutro("Rolled back");
  } catch (err) {
    spin.fail("Rollback failed");
    printFriendlyError(err);
    process.exit(1);
  }
}
