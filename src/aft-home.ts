/**
 * aft — local data directory (~/.aft by default)
 *
 * Tests set AFT_HOME to a temp dir so they never touch the developer's workset.
 */
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function aftHomeDir(): string {
  const dir = process.env.AFT_HOME?.trim() || join(homedir(), ".aft");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}
