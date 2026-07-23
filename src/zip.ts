/**
 * aft — zip helper for Lambda deployment packages
 */
import { spawn } from "node:child_process";
import { mkdirSync, unlinkSync, existsSync } from "node:fs";
import { dirname } from "node:path";

/** Zip directory contents (not the directory itself) into outPath. */
export function zipDirectory(
  sourceDir: string,
  outPath: string,
): Promise<void> {
  mkdirSync(dirname(outPath), { recursive: true });
  if (existsSync(outPath)) unlinkSync(outPath);

  return new Promise((resolve, reject) => {
    const child = spawn("zip", ["-r", "-q", outPath, "."], {
      cwd: sourceDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    child.stderr?.on("data", (b: Buffer) => {
      err += b.toString();
    });
    child.on("error", (spawnErr) => {
      const code = (spawnErr as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        reject(
          new Error(
            "`zip` command not found. Install it (e.g. `apt-get install zip`, `brew install zip`) and retry.",
          ),
        );
      } else {
        reject(spawnErr);
      }
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`zip failed (exit ${code}): ${err || outPath}`));
    });
  });
}
