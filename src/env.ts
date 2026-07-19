/**
 * aft — deploy-time env loading (Vercel-like, no Secrets Manager)
 *
 * Precedence (later wins for file/config layers; shell process.env wins overall):
 *   .env → .env.local → .env.production → .env.production.local → aft.json.env → process.env
 *
 * Secrets belong in .env.local (gitignored). Public defaults can live in aft.json.env.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AftConfig } from "./config.js";

export type DeployEnv = {
  /** Vars to inject into builds / Lambda (shell already applied for conflicts). */
  vars: Record<string, string>;
  /** Human-readable sources that contributed at least one key. */
  sources: string[];
  /** Number of keys after merge (not values). */
  count: number;
};

const ENV_FILES = [
  ".env",
  ".env.local",
  ".env.production",
  ".env.production.local",
] as const;

/** Minimal .env parser (KEY=VALUE, # comments, optional quotes). */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load deploy env from project files + optional aft.json.env.
 * Does not dump the whole shell into Lambda — only keys from files/config,
 * with process.env overriding when the same key is already set.
 */
export function loadDeployEnv(
  cwd: string,
  config?: AftConfig | null,
): DeployEnv {
  const layered: Record<string, string> = {};
  const sources: string[] = [];

  for (const name of ENV_FILES) {
    const path = join(cwd, name);
    if (!existsSync(path)) continue;
    const parsed = parseEnvFile(readFileSync(path, "utf8"));
    if (Object.keys(parsed).length === 0) continue;
    Object.assign(layered, parsed);
    sources.push(name);
  }

  if (config?.env && Object.keys(config.env).length > 0) {
    for (const [k, v] of Object.entries(config.env)) {
      if (typeof v === "string") layered[k] = v;
    }
    sources.push("aft.json");
  }

  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(layered)) {
    const fromShell = process.env[k];
    vars[k] = fromShell !== undefined ? fromShell : v;
  }

  return {
    vars,
    sources,
    count: Object.keys(vars).length,
  };
}

/** Merge deploy env into a child-process env (shell base; file/config fill gaps). */
export function mergeBuildEnv(
  deployEnv: DeployEnv,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...base };
  for (const [k, v] of Object.entries(deployEnv.vars)) {
    if (out[k] === undefined) out[k] = v;
  }
  return out;
}

/** One-line CLI note — names/counts only, never values. */
export function formatEnvLoaded(deployEnv: DeployEnv): string | null {
  if (deployEnv.count === 0) return null;
  const from =
    deployEnv.sources.length > 0
      ? deployEnv.sources.join(", ")
      : "environment";
  return `Loaded ${deployEnv.count} env var${deployEnv.count === 1 ? "" : "s"} from ${from}`;
}
