/**
 * aft ui — tiny localhost workset server (open-source, no cloud account)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exec } from "node:child_process";
import pc from "picocolors";
import {
  getProject,
  listDeployments,
  listProjectsWithStats,
  migrateStateIfNeeded,
} from "../db.js";
import { loadState } from "../config.js";
import { detectProject } from "../detect.js";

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
    return json(res, 200, { projects: listProjectsWithStats(false) });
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
    const cmd =
      process.platform === "darwin"
        ? `open "${project.path}"`
        : process.platform === "win32"
          ? `explorer "${project.path}"`
          : `xdg-open "${project.path}"`;
    exec(cmd);
    return json(res, 200, { opened: project.path });
  }

  const projectMatch = url.pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (req.method === "GET" && projectMatch) {
    const project = getProject(decodeURIComponent(projectMatch[1]));
    if (!project) return json(res, 404, { error: "not found" });
    const deployments = listDeployments(project.id);
    return json(res, 200, { project, deployments });
  }

  return json(res, 404, { error: "not found" });
}

function serveStatic(res: ServerResponse, filePath: string) {
  if (!existsSync(filePath)) {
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
  const cmd =
    process.platform === "darwin"
      ? `open "${url}"`
      : process.platform === "win32"
        ? `start "" "${url}"`
        : `xdg-open "${url}"`;
  exec(cmd);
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
        serveStatic(res, join(root, "index.html"));
        return;
      }
      serveStatic(res, join(root, url.pathname.replace(/^\//, "")));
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
