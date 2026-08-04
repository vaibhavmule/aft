/**
 * aft — Cloudflare static deploy orchestration (provider: cloudflare)
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import pc from "picocolors";
import type { AftConfig, AftState } from "../config.js";
import { loadState, saveState } from "../config.js";
import {
  resolveCloudflareAuth,
  type CloudflareAuth,
} from "../cloudflare-auth.js";
import {
  deployPagesDirectory,
  ensurePagesCustomDomain,
  ensurePagesProject,
} from "../cloudflare-pages.js";
import { newDeployId } from "../ids.js";
import { aftNote, aftOutro, aftSpinner } from "../term.js";
import { printFriendlyError } from "../errors.js";

export type CloudflareDeployOpts = {
  cwd: string;
  project: string;
  config: AftConfig | null;
  absDir: string;
  accountId?: string;
  /** Optional custom domain to attach (e.g. aft.page) */
  customDomain?: string;
  dryRun?: boolean;
};

export async function deployCloudflareStatic(
  opts: CloudflareDeployOpts,
): Promise<void> {
  const { cwd, project, absDir } = opts;

  if (opts.dryRun) {
    aftNote(
      [
        "provider  cloudflare (Pages)",
        `project   ${project}`,
        `upload    ${absDir}`,
        opts.customDomain
          ? `domain    ${opts.customDomain} (will attach)`
          : "domain    (pages.dev URL)",
        "",
        "Creates/uses a Cloudflare Pages project and uploads this folder.",
      ].join("\n"),
      "Plan",
    );
    aftOutro(pc.yellow("Dry run — no Cloudflare calls."));
    return;
  }

  let auth: CloudflareAuth;
  const login = aftSpinner();
  login.start("Checking Cloudflare credentials…");
  try {
    auth = resolveCloudflareAuth({ accountId: opts.accountId });
    login.succeed(`Cloudflare ready · account ${auth.accountId.slice(0, 8)}…`);
  } catch (err) {
    login.fail("Cloudflare login failed");
    printFriendlyError(err);
    aftNote(
      [
        "export CLOUDFLARE_API_TOKEN=…",
        "export CLOUDFLARE_ACCOUNT_ID=…",
        "aft deploy --provider cloudflare",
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

  const ensure = aftSpinner();
  ensure.start("Ensuring Pages project…");
  let pages;
  try {
    pages = await ensurePagesProject(auth, project);
    ensure.succeed(`Pages project · ${pages.name}`);
  } catch (err) {
    ensure.fail("Could not create Pages project");
    printFriendlyError(err);
    process.exit(1);
  }

  const up = aftSpinner();
  up.start(`Uploading ${absDir}…`);
  let deployed: { url: string; deploymentId?: string };
  try {
    deployed = await deployPagesDirectory({
      auth,
      projectName: project,
      directory: absDir,
      onLine: (line: string) => up.message(line.slice(0, 72)),
    });
    up.succeed("Uploaded to Cloudflare Pages");
  } catch (err) {
    up.fail("Upload failed");
    printFriendlyError(err);
    process.exit(1);
  }

  if (opts.customDomain) {
    const dom = aftSpinner();
    dom.start(`Attaching ${opts.customDomain}…`);
    try {
      await ensurePagesCustomDomain(auth, project, opts.customDomain);
      dom.succeed(`Domain · ${opts.customDomain}`);
    } catch (err) {
      dom.fail("Domain attach failed (deployment still live on pages.dev)");
      printFriendlyError(err);
    }
  }

  const primaryUrl = opts.customDomain
    ? `https://${opts.customDomain}`
    : deployed.url;

  const state: AftState = {
    ...prev,
    bucket: prev?.bucket ?? "",
    region: prev?.region ?? "cloudflare",
    accountId: auth.accountId,
    mode: "static",
    provider: "cloudflare",
    domainName: opts.customDomain ?? pages.subdomain + ".pages.dev",
    currentDeployId: depId,
    currentByEnv: {
      ...(prev?.currentByEnv ?? {}),
      production: depId,
    },
    lastDeployAt: new Date().toISOString(),
    cloudflare: {
      pagesProject: pages.name,
      pagesUrl: deployed.url,
      deploymentId: deployed.deploymentId,
      customDomain: opts.customDomain,
    },
  };
  saveState(state, cwd);

  aftNote(
    [
      primaryUrl,
      `env         production`,
      `pages       ${deployed.url}`,
      `project     ${pages.name}`,
      `deploy      ${depId}`,
      opts.customDomain
        ? `DNS may take a few minutes if ${opts.customDomain} is new to Pages.`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
    "Live",
  );
  aftOutro("Deployed to Cloudflare Pages");
}

/** Resolve deploy directory the same way AWS path does (caller passes abs). */
export function cloudflareDeployDirHint(config: AftConfig | null, cwd: string) {
  return join(cwd, config?.dir ?? ".");
}
