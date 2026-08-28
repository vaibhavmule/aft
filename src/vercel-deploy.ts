/**
 * aft — Vercel deployment helpers
 *
 * Uses @vercel/sdk for deployments to Vercel.
 * Credentials: VERCEL_TOKEN (or ~/.vercel/auth.json)
 */
import { Vercel } from "@vercel/sdk";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";
import type { VercelAuth } from "./vercel-auth.js";

export type VercelDeploymentResult = {
  url: string;
  deploymentId?: string;
  inspectorUrl?: string;
};

export type VercelProject = {
  name: string;
  url: string;
};

/** Vercel project name: lowercase, hyphens, alphanumeric. */
export function aftVercelProjectName(project: string): string {
  return project
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 58) || "aft-site";
}

/**
 * Recursively get all files in a directory
 */
function getAllFiles(dir: string, baseDir: string = dir): string[] {
  const files: string[] = [];
  const entries = readdirSync(dir);

  for (const entry of entries) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);

    if (stat.isDirectory()) {
      files.push(...getAllFiles(fullPath, baseDir));
    } else if (stat.isFile()) {
      files.push(relative(baseDir, fullPath));
    }
  }

  return files;
}

/**
 * Deploy a local directory to Vercel using @vercel/sdk.
 */
export async function deployVercelDirectory(opts: {
  auth: VercelAuth;
  projectName: string;
  directory: string;
  onProgress?: (message: string) => void;
}): Promise<VercelDeploymentResult> {
  const name = aftVercelProjectName(opts.projectName);
  const vercel = new Vercel({ bearerToken: opts.auth.token });

  try {
    opts.onProgress?.("Collecting files…");
    const filePaths = getAllFiles(opts.directory);
    opts.onProgress?.(`Found ${filePaths.length} files`);

    const files: Array<{
      file: string;
      data: string;
      encoding?: "utf-8" | "base64";
    }> = [];

    opts.onProgress?.("Reading files…");
    for (const filePath of filePaths) {
      const fullPath = join(opts.directory, filePath);
      const content = readFileSync(fullPath);
      
      const isBinary = content.some((byte) => byte === 0 || byte > 127);
      
      files.push({
        file: filePath,
        data: isBinary ? content.toString("base64") : content.toString("utf-8"),
        encoding: isBinary ? "base64" : "utf-8",
      });
    }

    opts.onProgress?.("Creating deployment…");
    const deployment = await vercel.deployments.createDeployment({
      requestBody: {
        name,
        files,
        target: "production",
        projectSettings: {
          framework: null,
        },
      },
      teamId: opts.auth.teamId,
    });

    opts.onProgress?.("Deployment created");

    let url = "";
    let deploymentId = deployment.id;
    let inspectorUrl: string | undefined;

    if ("url" in deployment) {
      url = deployment.url ? `https://${deployment.url}` : "";
      inspectorUrl = deployment.inspectorUrl ?? undefined;
    }

    opts.onProgress?.("Waiting for deployment to be ready…");
    
    let status = deployment.readyState;
    let attempts = 0;
    const maxAttempts = 60;

    while (
      status !== "READY" &&
      status !== "ERROR" &&
      status !== "CANCELED" &&
      attempts < maxAttempts
    ) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      attempts++;

      const updated = await vercel.deployments.getDeployment({
        idOrUrl: deploymentId,
        teamId: opts.auth.teamId,
      });

      status = updated.readyState;
      opts.onProgress?.(`Deployment status: ${status}`);
      
      if ("url" in updated && updated.url && !url) {
        url = `https://${updated.url}`;
      }
      if ("inspectorUrl" in updated && updated.inspectorUrl && !inspectorUrl) {
        inspectorUrl = updated.inspectorUrl ?? undefined;
      }
    }

    if (status === "ERROR") {
      throw new Error("Deployment failed");
    }

    if (status === "CANCELED") {
      throw new Error("Deployment was canceled");
    }

    if (status !== "READY") {
      throw new Error("Deployment timed out");
    }

    return {
      url,
      deploymentId,
      inspectorUrl,
    };
  } catch (err) {
    throw new Error(
      `Vercel deployment failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
