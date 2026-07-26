/**
 * aft — Cloudflare Pages helpers (static multi-tenant / BYO deploy)
 *
 * v1: one Cloudflare Pages project per aft project, direct directory upload
 * via Wrangler (same credential chain as CLOUDFLARE_API_TOKEN). R2 + Workers
 * for hosted aft.page come later; this provider is the BYO-Cloudflare lane.
 */
import { spawn } from "node:child_process";
import type { CloudflareAuth } from "./cloudflare-auth.js";
import { cloudflareApiBase } from "./cloudflare-auth.js";

export type CfPagesProject = {
  name: string;
  subdomain: string;
  url: string;
};

type CfApiResult<T> = {
  success: boolean;
  errors?: { message?: string; code?: number }[];
  result?: T;
};

async function cfFetch<T>(
  auth: CloudflareAuth,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${cloudflareApiBase(auth.accountId)}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${auth.apiToken}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as CfApiResult<T>;
  if (!body.success) {
    const msg =
      body.errors?.map((e) => e.message).filter(Boolean).join("; ") ||
      `Cloudflare API ${res.status}`;
    throw new Error(msg);
  }
  return body.result as T;
}

/** Pages project name: lowercase, hyphens, max 58 chars. */
export function aftPagesProjectName(project: string): string {
  return project
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 58) || "aft-site";
}

export async function ensurePagesProject(
  auth: CloudflareAuth,
  projectName: string,
): Promise<CfPagesProject> {
  const name = aftPagesProjectName(projectName);
  try {
    const existing = await cfFetch<{
      name: string;
      subdomain: string;
    }>(auth, `/pages/projects/${encodeURIComponent(name)}`);
    return {
      name: existing.name,
      subdomain: existing.subdomain,
      url: `https://${existing.subdomain}.pages.dev`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/not found|404|could not find/i.test(msg)) throw err;
  }

  const created = await cfFetch<{ name: string; subdomain: string }>(
    auth,
    `/pages/projects`,
    {
      method: "POST",
      body: JSON.stringify({
        name,
        production_branch: "production",
      }),
    },
  );
  return {
    name: created.name,
    subdomain: created.subdomain,
    url: `https://${created.subdomain}.pages.dev`,
  };
}

/**
 * Upload a local directory as a Pages deployment using `npx wrangler`.
 * Wrangler reads CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID from the env.
 */
export async function deployPagesDirectory(opts: {
  auth: CloudflareAuth;
  projectName: string;
  directory: string;
  branch?: string;
  onLine?: (line: string) => void;
}): Promise<{ url: string; deploymentId?: string }> {
  const name = aftPagesProjectName(opts.projectName);
  const env = {
    ...process.env,
    CLOUDFLARE_API_TOKEN: opts.auth.apiToken,
    CLOUDFLARE_ACCOUNT_ID: opts.auth.accountId,
  };
  const args = [
    "--yes",
    "wrangler@4",
    "pages",
    "deploy",
    opts.directory,
    `--project-name=${name}`,
    `--branch=${opts.branch ?? "production"}`,
    "--commit-dirty=true",
  ];

  const out = await runCapture("npx", args, {
    env,
    onLine: opts.onLine,
  });

  const urlMatch =
    out.match(/https:\/\/[a-z0-9.-]+\.pages\.dev\S*/i) ??
    out.match(/https:\/\/[a-z0-9.-]+\.aft\.page\S*/i);
  const idMatch = out.match(/Deployment\s+ID[:\s]+([a-f0-9-]+)/i);

  return {
    url: urlMatch?.[0]?.replace(/[.)]+$/, "") ?? `https://${name}.pages.dev`,
    deploymentId: idMatch?.[1],
  };
}

function runCapture(
  cmd: string,
  args: string[],
  opts: {
    env: NodeJS.ProcessEnv;
    onLine?: (line: string) => void;
  },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let buf = "";
    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      buf += text;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) opts.onLine?.(line.trim());
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(buf);
      else
        reject(
          new Error(
            `wrangler pages deploy failed (exit ${code})\n${buf.slice(-2000)}`,
          ),
        );
    });
  });
}

/** Attach a custom domain (e.g. aft.page) to a Pages project. */
export async function ensurePagesCustomDomain(
  auth: CloudflareAuth,
  projectName: string,
  domain: string,
): Promise<void> {
  const name = aftPagesProjectName(projectName);
  try {
    await cfFetch(
      auth,
      `/pages/projects/${encodeURIComponent(name)}/domains`,
      {
        method: "POST",
        body: JSON.stringify({ name: domain }),
      },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Already attached is fine.
    if (/already|exists|duplicate/i.test(msg)) return;
    throw err;
  }
}
