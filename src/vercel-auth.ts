/**
 * aft — Vercel auth (API token + team id)
 *
 * Resolution order (same idea as AWS CLI profiles — no proprietary aft login):
 *   1. VERCEL_TOKEN / VERCEL_ORG_ID env
 *   2. Local Vercel config (~/.vercel/auth.json)
 *
 * Create a token at: https://vercel.com/account/tokens
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type VercelAuth = {
  token: string;
  teamId?: string;
};

function vercelConfigPath(): string {
  return join(homedir(), ".vercel", "auth.json");
}

/** Best-effort parse of Vercel auth.json ({"token": "..."}). */
export function readVercelToken(): string | undefined {
  const path = vercelConfigPath();
  if (!existsSync(path)) return undefined;
  try {
    const json = JSON.parse(readFileSync(path, "utf8"));
    return json.token;
  } catch {
    return undefined;
  }
}

export function resolveVercelAuth(opts?: {
  teamId?: string;
}): VercelAuth {
  const token =
    process.env.VERCEL_TOKEN?.trim() ||
    process.env.VERCEL_AUTH_TOKEN?.trim() ||
    readVercelToken();
  const teamId =
    opts?.teamId?.trim() ||
    process.env.VERCEL_ORG_ID?.trim() ||
    process.env.VERCEL_TEAM_ID?.trim();

  if (!token) {
    throw new Error(
      "Missing Vercel credentials. Set VERCEL_TOKEN or create one at https://vercel.com/account/tokens",
    );
  }
  return { token, teamId };
}

export function vercelApiBase() {
  return "https://api.vercel.com";
}
