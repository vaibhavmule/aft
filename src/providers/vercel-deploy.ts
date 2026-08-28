/**
 * aft — Vercel static deploy orchestration (provider: vercel)
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import pc from "picocolors";
import type { AftConfig, AftState } from "../config.js";
import { loadState, saveState } from "../config.js";
import { resolveVercelAuth, type VercelAuth } from "../vercel-auth.js";
import { aftVercelProjectName, deployVercelDirectory } from "../vercel-deploy.js";
import { newDeployId } from "../ids.js";
import { aftNote, aftOutro, aftSpinner } from "../term.js";
import { printFriendlyError } from "../errors.js";

export type VercelDeployOpts = {
  cwd: string;
  project: string;
  config: AftConfig | null;
  absDir: string;
  teamId?: string;
  dryRun?: boolean;
};

export async function deployVercelStatic(
  opts: VercelDeployOpts,
): Promise<void> {
  const { cwd, project, absDir } = opts;

  if (opts.dryRun) {
    aftNote(
      [
        "provider  vercel",
        `project   ${project}`,
        `upload    ${absDir}`,
        "",
        "Creates/deploys to a Vercel project and uploads this folder.",
      ].join("\n"),
      "Plan",
    );
    aftOutro(pc.yellow("Dry run — no Vercel calls."));
    return;
  }

  let auth: VercelAuth;
  const login = aftSpinner();
  login.start("Checking Vercel credentials…");
  try {
    auth = resolveVercelAuth({ teamId: opts.teamId });
    login.succeed(
      `Vercel ready${auth.teamId ? ` · team ${auth.teamId.slice(0, 8)}…` : " · personal account"}`,
    );
  } catch (err) {
    login.fail("Vercel login failed");
    printFriendlyError(err);
    aftNote(
      [
        "export VERCEL_TOKEN=…      # Get one at https://vercel.com/account/tokens",
        "export VERCEL_ORG_ID=…     # Optional, for team deploys",
        "aft deploy --provider vercel",
      ].join("\n"),
      "Try",
    );
    process.exit(1);
  }

  if (!existsSync(absDir)) {
    printFriendlyError(new Error(`Deploy directory not found: ${absDir}`));
    process.exit(1);
  }

  const depId = newDeployId();
  const prev = loadState(cwd);

  const up = aftSpinner();
  up.start(`Deploying ${absDir} to Vercel…`);
  let deployed: { url: string; deploymentId?: string; inspectorUrl?: string };
  try {
    deployed = await deployVercelDirectory({
      auth,
      projectName: project,
      directory: absDir,
      onProgress: (msg: string) => up.message(msg.slice(0, 72)),
    });
    up.succeed("Deployed to Vercel");
  } catch (err) {
    up.fail("Deployment failed");
    printFriendlyError(err);
    process.exit(1);
  }

  const state: AftState = {
    ...prev,
    bucket: prev?.bucket ?? "",
    region: prev?.region ?? "vercel",
    accountId: auth.teamId ?? "personal",
    mode: "static",
    provider: "vercel",
    domainName: deployed.url.replace("https://", ""),
    currentDeployId: depId,
    currentByEnv: {
      ...(prev?.currentByEnv ?? {}),
      production: depId,
    },
    lastDeployAt: new Date().toISOString(),
    cloudflare: prev?.cloudflare,
  };
  saveState(state, cwd);

  aftNote(
    [
      pc.bold(pc.cyan(deployed.url)),
      `env         production`,
      `project     ${aftVercelProjectName(project)}`,
      `deploy      ${depId}`,
      deployed.deploymentId
        ? `deployment  ${deployed.deploymentId}`
        : "",
      deployed.inspectorUrl
        ? `inspector   ${deployed.inspectorUrl}`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
    "Live",
  );
  aftOutro("Deployed to Vercel");
}

/** Resolve deploy directory the same way AWS path does (caller passes abs). */
export function vercelDeployDirHint(config: AftConfig | null, cwd: string) {
  return join(cwd, config?.dir ?? ".");
}
