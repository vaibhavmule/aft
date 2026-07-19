/**
 * aft — Deployment Summary (Vercel-style transparency at end of deploy)
 *
 * Counts static assets by type and lists compute (Lambda) for SSR stacks.
 */
import { readdirSync, statSync, existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { aftNote } from "./term.js";

export type AssetCounts = {
  all: number;
  html: number;
  js: number;
  css: number;
  image: number;
  font: number;
  misc: number;
  bytes: number;
};

export type FunctionSummary = {
  name: string;
  role: string;
  runtime: string;
  memoryMb?: number;
  timeoutSec?: number;
};

export type DeploySummary = {
  framework: string;
  mode: "static" | "ssr";
  assets: AssetCounts;
  functions: FunctionSummary[];
  /** ISR / revalidation related resources (SSR) */
  isr: { kind: string; id: string }[];
  /** Count of env vars loaded at deploy (never values) */
  envVarCount?: number;
  createdAt: string;
};

const IMAGE_EXT = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".svg",
  ".ico",
]);
const FONT_EXT = new Set([".woff", ".woff2", ".ttf", ".otf", ".eot"]);
const JS_EXT = new Set([".js", ".mjs", ".cjs", ".map"]);

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === ".DS_Store" || entry === ".git" || entry === "node_modules")
      continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

export function countAssets(localDir: string): AssetCounts {
  const files = walk(localDir);
  const counts: AssetCounts = {
    all: 0,
    html: 0,
    js: 0,
    css: 0,
    image: 0,
    font: 0,
    misc: 0,
    bytes: 0,
  };
  for (const file of files) {
    const ext = extname(file).toLowerCase();
    const size = statSync(file).size;
    counts.all++;
    counts.bytes += size;
    if (ext === ".html" || ext === ".htm") counts.html++;
    else if (JS_EXT.has(ext)) counts.js++;
    else if (ext === ".css") counts.css++;
    else if (IMAGE_EXT.has(ext)) counts.image++;
    else if (FONT_EXT.has(ext)) counts.font++;
    else counts.misc++;
  }
  return counts;
}

export function buildDeploySummary(opts: {
  framework: string;
  mode: "static" | "ssr";
  assetsDir: string;
  functions?: FunctionSummary[];
  isr?: { kind: string; id: string }[];
  envVarCount?: number;
}): DeploySummary {
  return {
    framework: opts.framework,
    mode: opts.mode,
    assets: countAssets(opts.assetsDir),
    functions: opts.functions ?? [],
    isr: opts.isr ?? [],
    envVarCount: opts.envVarCount,
    createdAt: new Date().toISOString(),
  };
}

export function summaryPath(cwd: string) {
  return join(cwd, ".aft", "last-summary.json");
}

export function saveDeploySummary(summary: DeploySummary, cwd: string) {
  const dir = join(cwd, ".aft");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(summaryPath(cwd), JSON.stringify(summary, null, 2) + "\n");
}

export function loadDeploySummary(cwd: string): DeploySummary | null {
  const path = summaryPath(cwd);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as DeploySummary;
  } catch {
    return null;
  }
}

/** Print a Vercel-like Deployment Summary to the terminal. */
export function printDeploySummary(summary: DeploySummary) {
  const a = summary.assets;
  const lines = [
    `${summary.framework} · ${summary.mode}`,
    `Static Assets  ${a.all}  · HTML ${a.html} · JS ${a.js} · CSS ${a.css} · Image ${a.image} · Font ${a.font} · Misc ${a.misc}`,
  ];
  if (summary.functions.length) {
    lines.push(`Functions      ${summary.functions.length}`);
    for (const fn of summary.functions) {
      const mem = fn.memoryMb ? `${fn.memoryMb} MB` : "";
      const to = fn.timeoutSec ? `≤ ${fn.timeoutSec}s` : "";
      lines.push(
        `  ${fn.role.padEnd(12)} ${fn.name}  ${fn.runtime}${mem ? ` · ${mem}` : ""}${to ? ` · ${to}` : ""}`,
      );
    }
  } else {
    lines.push(`Functions      0`);
  }
  if (summary.isr.length) {
    lines.push(`ISR / cache    ${summary.isr.length}`);
    for (const i of summary.isr) {
      lines.push(`  ${i.kind.padEnd(12)} ${i.id}`);
    }
  }
  if (summary.envVarCount != null && summary.envVarCount > 0) {
    lines.push(
      `Env            ${summary.envVarCount} var${summary.envVarCount === 1 ? "" : "s"} loaded`,
    );
  }
  aftNote(lines.join("\n"), "Deployment Summary");
}
