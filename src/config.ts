/**
 * aft — project config + local deploy state
 *
 * aft.json   → committed (or not) project settings
 * .aft/state.json → local only (bucket + distribution IDs); gitignored
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detectProject } from "./detect.js";

export type AftConfig = {
  name: string;
  dir: string;
  region: string;
  spa?: boolean;
  /** Run framework build before upload when a build script exists */
  build?: boolean;
  framework?: string;
  /** Non-secret / shareable public env defaults (secrets → .env.local) */
  env?: Record<string, string>;
  /** Deploy target — aws (default), cloudflare Pages, or vercel */
  provider?: "aws" | "cloudflare" | "vercel";
};

export type AftState = {
  /** Local workset project id (proj_…) */
  projectId?: string;
  /** AWS account that owns these resources (destroy must match) */
  accountId?: string;
  bucket: string;
  region: string;
  distributionId?: string;
  domainName?: string;
  lastDeployAt?: string;
  /** static SPA/HTML vs Next.js SSR (OpenNext) */
  mode?: "static" | "ssr";
  /** Which cloud this state was last deployed to */
  provider?: "aws" | "cloudflare" | "vercel";
  serverFunctionName?: string;
  imageFunctionName?: string;
  revalidationFunctionName?: string;
  revalidationQueueUrl?: string;
  cacheTableName?: string;
  serverFunctionUrl?: string;
  imageFunctionUrl?: string;
  /** IAM execution role name for SSR Lambdas */
  lambdaRoleName?: string;
  /** Currently live deploy id (production OriginPath) */
  currentDeployId?: string;
  /** Current deploy id per named environment */
  currentByEnv?: Record<string, string>;
  /** S3 Origin Access Control id/name */
  oacId?: string;
  oacName?: string;
  /** Lambda Function URL OAC (SSR) */
  lambdaOacId?: string;
  lambdaOacName?: string;
  /** CloudFront Function names created for this project */
  cloudFrontFunctionNames?: string[];
  /** Cloudflare Pages state when provider === cloudflare */
  cloudflare?: {
    pagesProject?: string;
    pagesUrl?: string;
    deploymentId?: string;
    customDomain?: string;
  };
};

const CONFIG_FILE = "aft.json";
const STATE_DIR = ".aft";
const STATE_FILE = "state.json";

export function configPath(cwd = process.cwd()) {
  return join(cwd, CONFIG_FILE);
}

export function statePath(cwd = process.cwd()) {
  return join(cwd, STATE_DIR, STATE_FILE);
}

export function loadConfig(cwd = process.cwd()): AftConfig | null {
  const path = configPath(cwd);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as AftConfig;
}

export function saveConfig(config: AftConfig, cwd = process.cwd()) {
  writeFileSync(configPath(cwd), JSON.stringify(config, null, 2) + "\n");
}

export function loadState(cwd = process.cwd()): AftState | null {
  const path = statePath(cwd);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as AftState;
}

export function saveState(state: AftState, cwd = process.cwd()) {
  const dir = join(cwd, STATE_DIR);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(statePath(cwd), JSON.stringify(state, null, 2) + "\n");
}

/** Prefer explicit --dir / aft.json, else detection + common folder names. */
export function resolveDeployDir(
  config: AftConfig | null,
  override?: string,
  cwd = process.cwd(),
) {
  if (override) return override;
  if (config?.dir) {
    if (existsSync(join(cwd, config.dir))) return config.dir;
    return config.dir;
  }
  const detected = detectProject(cwd);
  const candidates = [detected.outDir, "dist", "build", "out", "."];
  for (const c of candidates) {
    if (
      existsSync(join(cwd, c, "index.html")) ||
      (c !== "." && existsSync(join(cwd, c)))
    ) {
      return c;
    }
  }
  return detected.outDir;
}
