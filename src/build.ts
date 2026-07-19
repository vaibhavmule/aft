/**
 * aft — local build runner
 *
 * Picks npm / pnpm / yarn / bun from lockfiles, then runs the detected
 * build script before upload (same idea as Amplify/Vercel build step).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

function packageManager(cwd: string): "pnpm" | "yarn" | "bun" | "npm" {
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  if (existsSync(join(cwd, "bun.lockb")) || existsSync(join(cwd, "bun.lock")))
    return "bun";
  return "npm";
}

export function runBuild(
  cwd: string,
  script: string,
  onLine?: (line: string) => void,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  const pm = packageManager(cwd);
  const args =
    pm === "npm"
      ? ["run", script]
      : pm === "yarn"
        ? [script]
        : pm === "pnpm"
          ? ["run", script]
          : ["run", script];

  return new Promise((resolve, reject) => {
    const child = spawn(pm, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...(env ?? process.env), FORCE_COLOR: "0" },
      shell: process.platform === "win32",
    });

    const handle = (buf: Buffer) => {
      const text = buf.toString();
      for (const line of text.split("\n")) {
        if (line.trim()) onLine?.(line.trimEnd());
      }
    };

    child.stdout?.on("data", handle);
    child.stderr?.on("data", handle);

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${pm} run ${script} failed (exit ${code})`));
    });
  });
}
