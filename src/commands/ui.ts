/**
 * aft ui — tiny localhost workset server (open-source, no cloud account)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import pc from "picocolors";
import {
  getProject,
  listDeployments,
  listProjectsWithStats,
  migrateStateIfNeeded,
} from "../db.js";
import { loadState } from "../config.js";
import { detectProject } from "../detect.js";
import {
  estimateStackCost,
  inventoryFromState,
} from "../cost.js";
import { loadDeploySummary } from "../summary.js";
import type { DeploySummary } from "../summary.js";
import {
  assertDestroyableState,
  destroyProject,
  previewDestroy,
} from "../destroy-project.js";
import { createAwsClients } from "../aws.js";
import { promoteDeploy } from "../promote.js";
import type { DeploymentRow } from "../db.js";

function parseDeploySummary(row: DeploymentRow): DeploySummary | null {
  if (!row.summary_json) return null;
  try {
    return JSON.parse(row.summary_json) as DeploySummary;
  } catch {
    return null;
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));

function publicDir() {
  // dist/commands → dist/ui/public  OR  src/commands → src/ui/public
  const candidates = [
    join(__dirname, "../ui/public"),
    join(__dirname, "../../src/ui/public"),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, "index.html"))) return c;
  }
  return join(__dirname, "../ui/public");
}

function json(res: ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error("Invalid JSON body");
  }
}

function maybeMigrateCwd() {
  // If user opened UI while sitting in a deployed project, import state.
  const cwd = process.cwd();
  const state = loadState(cwd);
  if (!state?.bucket && !state?.domainName) return;
  const detected = detectProject(cwd);
  migrateStateIfNeeded({
    path: cwd,
    name: cwd.split("/").pop() ?? "app",
    region: state.region,
    framework: detected.framework,
    bucket: state.bucket || undefined,
    distributionId: state.distributionId,
    domain: state.domainName,
    projectId: state.projectId,
  });
}

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (req.method === "GET" && url.pathname === "/api/projects") {
    maybeMigrateCwd();
    const includeArchived = url.searchParams.get("archived") !== "0";
    return json(res, 200, {
      projects: listProjectsWithStats(includeArchived),
    });
  }

  if (req.method === "GET" && url.pathname === "/api/health") {
    return json(res, 200, { ok: true, db: "~/.aft/aft.sqlite" });
  }

  const openMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/open$/);
  if (req.method === "POST" && openMatch) {
    const project = getProject(decodeURIComponent(openMatch[1]));
    if (!project) return json(res, 404, { error: "not found" });
    if (!existsSync(project.path)) {
      return json(res, 404, { error: `folder missing: ${project.path}` });
    }
    const [openCmd, openArgs] =
      process.platform === "darwin"
        ? ["open", [project.path]]
        : process.platform === "win32"
          ? ["explorer", [project.path]]
          : ["xdg-open", [project.path]];
    execFile(openCmd, openArgs);
    return json(res, 200, { opened: project.path });
  }

  const destroyPreviewMatch = url.pathname.match(
    /^\/api\/projects\/([^/]+)\/destroy-preview$/,
  );
  if (req.method === "POST" && destroyPreviewMatch) {
    const project = getProject(decodeURIComponent(destroyPreviewMatch[1]));
    if (!project) return json(res, 404, { error: "not found" });
    if (project.archived) {
      return json(res, 400, { error: "Project already archived." });
    }
    if (!existsSync(project.path)) {
      return json(res, 404, { error: `folder missing: ${project.path}` });
    }
    let body: Record<string, unknown> = {};
    try {
      body = await readJsonBody(req);
    } catch {
      body = {};
    }
    try {
      const preview = await previewDestroy({
        cwd: project.path,
        profile:
          typeof body.profile === "string" ? body.profile : undefined,
      });
      return json(res, 200, {
        ok: true,
        accountId: preview.accountId,
        mode: preview.mode,
        presentCount: preview.presentCount,
        before: preview.before,
      });
    } catch (err) {
      return json(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const destroyMatch = url.pathname.match(
    /^\/api\/projects\/([^/]+)\/destroy$/,
  );
  if (req.method === "POST" && destroyMatch) {
    const project = getProject(decodeURIComponent(destroyMatch[1]));
    if (!project) return json(res, 404, { error: "not found" });
    if (project.archived) {
      return json(res, 400, {
        error: "Project already archived — AWS stack was destroyed.",
      });
    }
    if (!existsSync(project.path)) {
      return json(res, 404, { error: `folder missing: ${project.path}` });
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return json(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    if (body.confirm !== true) {
      return json(res, 400, {
        error: "Set confirm: true after reviewing the inventory.",
      });
    }
    const confirmName =
      typeof body.confirmName === "string" ? body.confirmName.trim() : "";
    if (confirmName !== project.name) {
      return json(res, 400, {
        error: `Type the project name exactly to confirm: ${project.name}`,
      });
    }

    const state = loadState(project.path);
    try {
      assertDestroyableState(state);
    } catch (err) {
      return json(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const steps: string[] = [];
    try {
      const result = await destroyProject({
        cwd: project.path,
        profile:
          typeof body.profile === "string" ? body.profile : undefined,
        onProgress: (msg) => {
          steps.push(msg);
        },
      });
      if (!result.verifiedClean) {
        return json(res, 500, {
          ok: false,
          error: `Destroy incomplete — ${result.remaining.length} resource(s) still in AWS. Local state kept; retry destroy.`,
          verifiedClean: false,
          before: result.before,
          after: result.after,
          remaining: result.remaining,
          deleted: result.deleted,
          steps,
          accountId: result.accountId,
        });
      }
      return json(res, 200, {
        ok: true,
        verifiedClean: true,
        archivedProjectId: result.archivedProjectId ?? project.id,
        mode: result.mode,
        before: result.before,
        after: result.after,
        deleted: result.deleted,
        accountId: result.accountId,
        steps,
      });
    } catch (err) {
      return json(res, 500, {
        error: err instanceof Error ? err.message : String(err),
        steps,
      });
    }
  }

  const rollbackMatch = url.pathname.match(
    /^\/api\/projects\/([^/]+)\/rollback$/,
  );
  if (req.method === "POST" && rollbackMatch) {
    const project = getProject(decodeURIComponent(rollbackMatch[1]));
    if (!project) return json(res, 404, { error: "not found" });
    if (project.archived) {
      return json(res, 400, {
        error: "Project archived — AWS stack was destroyed.",
      });
    }
    if (!existsSync(project.path)) {
      return json(res, 404, { error: `folder missing: ${project.path}` });
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return json(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const deployId =
      typeof body.deployId === "string" ? body.deployId.trim() : "";
    if (!deployId) {
      return json(res, 400, { error: "deployId is required" });
    }

    const state = loadState(project.path);
    if (!state?.distributionId) {
      return json(res, 400, {
        error: "No .aft/state.json for this project — redeploy first.",
      });
    }
    if (state.mode === "ssr") {
      return json(res, 400, {
        error:
          "Rollback is not supported for Next.js SSR yet (static / SPA only).",
      });
    }

    try {
      const aws = await createAwsClients({
        region: state.region,
        profile:
          typeof body.profile === "string" ? body.profile : undefined,
      });
      const result = await promoteDeploy({
        cf: aws.cloudfront,
        state,
        projectId: project.id,
        projectName: project.name,
        deployId,
        env:
          typeof body.env === "string" ? body.env : undefined,
        cwd: project.path,
        accountId: aws.accountId,
      });
      return json(res, 200, { ok: true, ...result });
    } catch (err) {
      return json(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const projectMatch = url.pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (req.method === "GET" && projectMatch) {
    const project = getProject(decodeURIComponent(projectMatch[1]));
    if (!project) return json(res, 404, { error: "not found" });
    const deployments = listDeployments(project.id).map((d) => ({
      ...d,
      summary: parseDeploySummary(d),
    }));
    const state = existsSync(project.path) ? loadState(project.path) : null;
    const mode =
      state?.mode ??
      (project.framework === "next-ssr" ? "ssr" : "static");
    const bytes = deployments[0]?.bytes_uploaded ?? 0;
    const inventory = state
      ? inventoryFromState(state, { project: project.name })
      : inventoryFromState(
          {
            mode,
            bucket: project.bucket ?? undefined,
            distributionId: project.distribution_id ?? undefined,
            domainName: project.domain ?? undefined,
            region: project.region,
          },
          { project: project.name },
        );
    const cost = estimateStackCost(mode, bytes);
    // Prefer per-deploy summary; fall back to last-summary.json for older rows
    const deploySummary =
      deployments[0]?.summary ??
      (existsSync(project.path) ? loadDeploySummary(project.path) : null);
    return json(res, 200, {
      project,
      deployments,
      mode,
      inventory,
      cost,
      deploySummary,
    });
  }

  return json(res, 404, { error: "not found" });
}

/** Resolve symlinks when the path exists; otherwise fall back to path.resolve. */
function resolvePath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/**
 * Explicit containment check — never serve a path that resolves outside root.
 * Uses realpath so a symlink inside root that points outside is rejected.
 */
export function isWithinRoot(root: string, filePath: string): boolean {
  const resolvedRoot = resolvePath(root);
  const resolvedFile = resolvePath(filePath);
  return (
    resolvedFile === resolvedRoot ||
    resolvedFile.startsWith(resolvedRoot + sep)
  );
}

function serveStatic(res: ServerResponse, root: string, filePath: string) {
  if (!isWithinRoot(root, filePath) || !existsSync(filePath)) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const html = readFileSync(filePath);
  const type = filePath.endsWith(".css")
    ? "text/css"
    : filePath.endsWith(".js")
      ? "text/javascript"
      : "text/html";
  res.writeHead(200, { "Content-Type": type });
  res.end(html);
}

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  execFile(cmd, args);
}

export async function uiCommand(opts: { port?: string; noOpen?: boolean }) {
  const port = Number(opts.port ?? 8787);
  const root = publicDir();

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      if (url.pathname.startsWith("/api/")) {
        await handleApi(req, res, url);
        return;
      }
      if (url.pathname === "/" || url.pathname === "/index.html") {
        serveStatic(res, root, join(root, "index.html"));
        return;
      }
      serveStatic(res, root, join(root, url.pathname.replace(/^\//, "")));
    } catch (err) {
      json(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(port, "127.0.0.1", () => resolve());
    server.on("error", reject);
  });

  const url = `http://127.0.0.1:${port}`;
  console.log(pc.bold("aft ui"));
  console.log(`  workset  ${pc.cyan(url)}`);
  console.log(pc.dim("  Local only. Data: ~/.aft/aft.sqlite"));
  console.log(pc.dim("  Press Ctrl+C to stop."));

  if (!opts.noOpen) openBrowser(url);
}
