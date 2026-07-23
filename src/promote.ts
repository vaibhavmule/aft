/**
 * aft — promote a previous immutable deploy to an environment URL
 *
 * production → /  |  other envs → /e/{env}/
 * Static / SPA only — SSR (Lambda) versioning is not supported yet.
 */
import type { CloudFrontClient } from "@aws-sdk/client-cloudfront";
import {
  getDeployment,
  markDeploymentCurrent,
  type DeploymentRow,
} from "./db.js";
import type { AftState } from "./config.js";
import { saveState } from "./config.js";
import {
  invalidateDistribution,
  setEnvironmentOriginPath,
} from "./cloudfront.js";
import { deployS3Prefix } from "./deploy-urls.js";
import {
  DEFAULT_ENV,
  environmentUrl,
  isProductionEnv,
  normalizeEnv,
} from "./environments.js";
import { assertStateAccount } from "./state-guards.js";

export type PromoteResult = {
  deployId: string;
  env: string;
  envUrl: string;
  previewUrl: string | null;
  previousDeployId: string | undefined;
};

export function assertRollbackable(
  state: AftState | null,
  deployId: string,
  projectId: string | undefined,
): DeploymentRow {
  if (!state?.distributionId || !state.domainName) {
    throw new Error("No CloudFront distribution in .aft/state.json — deploy first.");
  }
  if (state.mode === "ssr") {
    throw new Error(
      "Rollback is not supported for Next.js SSR yet (Lambda versions). Static / SPA only.",
    );
  }
  const row = getDeployment(deployId);
  if (!row) {
    throw new Error(`Unknown deploy ${deployId}. Check aft status or aft ui.`);
  }
  if (projectId && row.project_id !== projectId) {
    throw new Error(`Deploy ${deployId} does not belong to this project.`);
  }
  if (row.status !== "success") {
    throw new Error(`Deploy ${deployId} status is ${row.status}, not success.`);
  }
  if (!row.s3_prefix && !deployId.startsWith("dep_")) {
    throw new Error(
      `Deploy ${deployId} has no S3 prefix (pre-versioning deploy). Redeploy once, then rollback works.`,
    );
  }
  return row;
}

/** Point an environment URL at an existing deploy prefix and record it as current. */
export async function promoteDeploy(opts: {
  cf: CloudFrontClient;
  state: AftState;
  projectId: string;
  projectName: string;
  deployId: string;
  env?: string;
  cwd?: string;
  invalidate?: boolean;
  /** When set, refuse promote if state was deployed to another account */
  accountId?: string;
}): Promise<PromoteResult> {
  if (opts.accountId) {
    assertStateAccount(opts.state, opts.accountId);
  }
  const env = normalizeEnv(opts.env ?? DEFAULT_ENV);
  const row = assertRollbackable(opts.state, opts.deployId, opts.projectId);
  const prefix = row.s3_prefix ?? deployS3Prefix(opts.deployId);
  const currentByEnv = { ...(opts.state.currentByEnv ?? {}) };
  if (opts.state.currentDeployId && !currentByEnv[DEFAULT_ENV]) {
    currentByEnv[DEFAULT_ENV] = opts.state.currentDeployId;
  }
  const previousDeployId = currentByEnv[env];

  await setEnvironmentOriginPath(opts.cf, {
    distributionId: opts.state.distributionId!,
    project: opts.projectName,
    env,
    deployPrefix: prefix,
  });

  if (opts.invalidate !== false) {
    await invalidateDistribution(opts.cf, opts.state.distributionId!);
  }

  markDeploymentCurrent(opts.projectId, opts.deployId, env);
  currentByEnv[env] = opts.deployId;
  saveState(
    {
      ...opts.state,
      ...(opts.accountId ? { accountId: opts.accountId } : {}),
      currentByEnv,
      currentDeployId: isProductionEnv(env)
        ? opts.deployId
        : opts.state.currentDeployId ?? currentByEnv[DEFAULT_ENV],
      lastDeployAt: new Date().toISOString(),
    },
    opts.cwd,
  );

  return {
    deployId: opts.deployId,
    env,
    envUrl: environmentUrl(opts.state.domainName!, env),
    previewUrl: row.preview_url,
    previousDeployId,
  };
}
