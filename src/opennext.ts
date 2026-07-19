/**
 * aft — OpenNext build integration
 *
 * Runs `npx @opennextjs/aws build` and resolves the `.open-next` output
 * layout used for Lambda + S3 + CloudFront deploy.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export type OpenNextOutput = {
  root: string;
  assetsDir: string;
  cacheDir: string | null;
  serverDir: string;
  imageDir: string | null;
  revalidationDir: string | null;
  /** Top-level public asset paths for CloudFront behaviors (excludes `_next`). */
  publicBehaviors: string[];
};

function run(
  cmd: string,
  args: string[],
  cwd: string,
  onLine?: (line: string) => void,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...(env ?? process.env), FORCE_COLOR: "0" },
      shell: process.platform === "win32",
    });

    const handle = (buf: Buffer) => {
      for (const line of buf.toString().split("\n")) {
        if (line.trim()) onLine?.(line.trimEnd());
      }
    };

    child.stdout?.on("data", handle);
    child.stderr?.on("data", handle);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(
            `${cmd} ${args.join(" ")} failed (exit ${code}). Is this a Next.js app?`,
          ),
        );
    });
  });
}

/** Build with OpenNext (runs `next build` internally, then packages for AWS). */
export async function runOpenNextBuild(
  cwd: string,
  onLine?: (line: string) => void,
  env?: NodeJS.ProcessEnv,
): Promise<OpenNextOutput> {
  onLine?.("Running OpenNext build (@opennextjs/aws)…");
  await run(
    "npx",
    ["--yes", "@opennextjs/aws@latest", "build"],
    cwd,
    onLine,
    env,
  );
  return resolveOpenNextOutput(cwd);
}

/**
 * Locate OpenNext artifacts. Supports current `server-functions/default`
 * and older `server-function` layouts.
 */
export function resolveOpenNextOutput(cwd: string): OpenNextOutput {
  const root = join(cwd, ".open-next");
  if (!existsSync(root)) {
    throw new Error(
      "OpenNext output not found (.open-next/). Run the OpenNext build first.",
    );
  }

  const assetsDir = join(root, "assets");
  if (!existsSync(assetsDir)) {
    throw new Error("Missing .open-next/assets — OpenNext build incomplete.");
  }

  const serverCandidates = [
    join(root, "server-functions", "default"),
    join(root, "server-function"),
  ];
  const serverDir = serverCandidates.find((p) => existsSync(join(p, "index.mjs")));
  if (!serverDir) {
    throw new Error(
      "Missing OpenNext server function (expected server-functions/default or server-function).",
    );
  }

  const cacheDir = existsSync(join(root, "cache")) ? join(root, "cache") : null;
  const imageDir = existsSync(join(root, "image-optimization-function", "index.mjs"))
    ? join(root, "image-optimization-function")
    : null;
  const revalidationDir = existsSync(join(root, "revalidation-function", "index.mjs"))
    ? join(root, "revalidation-function")
    : null;

  return {
    root,
    assetsDir,
    cacheDir,
    serverDir,
    imageDir,
    revalidationDir,
    publicBehaviors: collectPublicBehaviors(assetsDir),
  };
}

/** CloudFront path patterns for public/ (non-hashed) assets. */
function collectPublicBehaviors(assetsDir: string): string[] {
  const behaviors: string[] = [];
  for (const entry of readdirSync(assetsDir)) {
    if (entry === "_next" || entry.startsWith(".")) continue;
    const full = join(assetsDir, entry);
    const st = statSync(full);
    if (st.isDirectory()) behaviors.push(`/${entry}/*`);
    else behaviors.push(`/${entry}`);
  }
  // CloudFront default quota is 25 behaviors; keep headroom for static/image/default.
  return behaviors.slice(0, 20);
}
