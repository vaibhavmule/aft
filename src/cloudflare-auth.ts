/**
 * aft — Cloudflare auth (API token + account id)
 *
 * Resolution order (same idea as AWS CLI profiles — no proprietary aft login):
 *   1. CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID env
 *   2. Local Wrangler OAuth config (~/.wrangler or Preferences/.wrangler)
 *
 * Create a token with: Account · Cloudflare Pages · Edit, and Zone · DNS · Edit
 * if attaching custom domains — or run `npx wrangler login`.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type CloudflareAuth = {
  apiToken: string;
  accountId: string;
};

function wranglerConfigPaths(): string[] {
  const home = homedir();
  return [
    join(home, "Library/Preferences/.wrangler/config/default.toml"),
    join(home, ".wrangler/config/default.toml"),
    join(home, ".config/.wrangler/config/default.toml"),
  ];
}

/** Best-effort parse of wrangler default.toml (oauth_token=…). */
export function readWranglerOAuthToken(): string | undefined {
  for (const path of wranglerConfigPaths()) {
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    const m = text.match(/^\s*oauth_token\s*=\s*"([^"]+)"/m);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

export function resolveCloudflareAuth(opts?: {
  accountId?: string;
}): CloudflareAuth {
  const apiToken =
    process.env.CLOUDFLARE_API_TOKEN?.trim() || readWranglerOAuthToken();
  const accountId =
    opts?.accountId?.trim() ||
    process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ||
    process.env.CF_ACCOUNT_ID?.trim();

  if (!apiToken) {
    throw new Error(
      "Missing Cloudflare credentials. Run `npx wrangler login` or set CLOUDFLARE_API_TOKEN.",
    );
  }
  if (!accountId) {
    throw new Error(
      "Missing CLOUDFLARE_ACCOUNT_ID (or pass --account-id). Find it on the Cloudflare dashboard overview / `wrangler whoami`.",
    );
  }
  return { apiToken, accountId };
}

export function cloudflareApiBase(accountId: string) {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
}
