/**
 * aft — local workset SQLite DB (~/.aft/aft.sqlite)
 *
 * Open-source local index of projects + deployments. Cloud sync is a later product.
 */
import { DatabaseSync } from "node:sqlite";
import { aftHomeDir } from "./aft-home.js";
import { newDeployId, newProjectId } from "./ids.js";
import { join } from "node:path";

export type ProjectRow = {
  id: string;
  name: string;
  path: string;
  region: string;
  framework: string | null;
  bucket: string | null;
  distribution_id: string | null;
  domain: string | null;
  archived: number;
  created_at: string;
  updated_at: string;
};

export type DeploymentRow = {
  id: string;
  project_id: string;
  status: string;
  url: string | null;
  /** Immutable preview URL for this deploy (https://…/d/{id}/) */
  preview_url: string | null;
  /** S3 key prefix e.g. deploys/dep_abc */
  s3_prefix: string | null;
  /** 1 = currently serving this row's environment URL */
  is_current: number;
  /** Named environment: production | staging | dev | … */
  environment: string;
  bytes_uploaded: number;
  duration_ms: number;
  estimated_cost_usd: number | null;
  /** JSON string of DeploySummary for this deploy (nullable for older rows) */
  summary_json: string | null;
  created_at: string;
};

function aftHome() {
  return aftHomeDir();
}

export function dbPath() {
  return join(aftHome(), "aft.sqlite");
}

let cached: DatabaseSync | null = null;

/** Close cached DB so the next getDb() uses current AFT_HOME (tests only). */
export function resetDbCacheForTests() {
  if (cached) {
    try {
      cached.close();
    } catch {
      // already closed
    }
    cached = null;
  }
}

export function getDb(): DatabaseSync {
  if (cached) return cached;
  const db = new DatabaseSync(dbPath());
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      region TEXT NOT NULL,
      framework TEXT,
      bucket TEXT,
      distribution_id TEXT,
      domain TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deployments (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      status TEXT NOT NULL,
      url TEXT,
      bytes_uploaded INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL,
      summary_json TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );
    CREATE INDEX IF NOT EXISTS idx_deployments_project
      ON deployments(project_id, created_at DESC);
  `);
  migrateDeploymentsSchema(db);
  cached = db;
  return db;
}

function migrateDeploymentsSchema(db: DatabaseSync) {
  const cols = db
    .prepare(`PRAGMA table_info(deployments)`)
    .all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("summary_json")) {
    db.exec(`ALTER TABLE deployments ADD COLUMN summary_json TEXT`);
  }
  if (!names.has("preview_url")) {
    db.exec(`ALTER TABLE deployments ADD COLUMN preview_url TEXT`);
  }
  if (!names.has("s3_prefix")) {
    db.exec(`ALTER TABLE deployments ADD COLUMN s3_prefix TEXT`);
  }
  if (!names.has("is_current")) {
    db.exec(
      `ALTER TABLE deployments ADD COLUMN is_current INTEGER NOT NULL DEFAULT 0`,
    );
  }
  if (!names.has("environment")) {
    db.exec(
      `ALTER TABLE deployments ADD COLUMN environment TEXT NOT NULL DEFAULT 'production'`,
    );
  }
}

export function upsertProject(input: {
  id?: string;
  name: string;
  path: string;
  region: string;
  framework?: string;
  bucket?: string;
  distributionId?: string;
  domain?: string;
}): ProjectRow {
  const db = getDb();
  const now = new Date().toISOString();
  const existing = db
    .prepare("SELECT * FROM projects WHERE path = ?")
    .get(input.path) as ProjectRow | undefined;

  if (existing) {
    db.prepare(
      `UPDATE projects SET
        name = ?, region = ?, framework = ?, bucket = ?,
        distribution_id = ?, domain = ?, archived = 0, updated_at = ?
       WHERE id = ?`,
    ).run(
      input.name,
      input.region,
      input.framework ?? existing.framework,
      input.bucket ?? existing.bucket,
      input.distributionId ?? existing.distribution_id,
      input.domain ?? existing.domain,
      now,
      existing.id,
    );
    return db.prepare("SELECT * FROM projects WHERE id = ?").get(existing.id) as ProjectRow;
  }

  const id = input.id ?? newProjectId();
  db.prepare(
    `INSERT INTO projects
      (id, name, path, region, framework, bucket, distribution_id, domain, archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  ).run(
    id,
    input.name,
    input.path,
    input.region,
    input.framework ?? null,
    input.bucket ?? null,
    input.distributionId ?? null,
    input.domain ?? null,
    now,
    now,
  );
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow;
}

export function recordDeployment(input: {
  projectId: string;
  /** Optional fixed id (for upload-before-record); otherwise generated */
  id?: string;
  status: string;
  url?: string;
  previewUrl?: string;
  s3Prefix?: string;
  isCurrent?: boolean;
  environment?: string;
  bytesUploaded: number;
  durationMs: number;
  estimatedCostUsd?: number;
  /** DeploySummary object — stored as JSON on this row */
  summary?: unknown;
}): DeploymentRow {
  const db = getDb();
  const id = input.id ?? newDeployId();
  const now = new Date().toISOString();
  const summaryJson =
    input.summary != null ? JSON.stringify(input.summary) : null;
  const environment = input.environment ?? "production";

  if (input.isCurrent) {
    db.prepare(
      `UPDATE deployments SET is_current = 0
       WHERE project_id = ? AND IFNULL(environment, 'production') = ?`,
    ).run(input.projectId, environment);
  }

  db.prepare(
    `INSERT INTO deployments
      (id, project_id, status, url, preview_url, s3_prefix, is_current, environment,
       bytes_uploaded, duration_ms, estimated_cost_usd, summary_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.projectId,
    input.status,
    input.url ?? null,
    input.previewUrl ?? null,
    input.s3Prefix ?? null,
    input.isCurrent ? 1 : 0,
    environment,
    input.bytesUploaded,
    input.durationMs,
    input.estimatedCostUsd ?? null,
    summaryJson,
    now,
  );
  return db.prepare("SELECT * FROM deployments WHERE id = ?").get(id) as DeploymentRow;
}

export function getDeployment(id: string): DeploymentRow | undefined {
  return getDb().prepare("SELECT * FROM deployments WHERE id = ?").get(id) as
    | DeploymentRow
    | undefined;
}

export function markDeploymentCurrent(
  projectId: string,
  deployId: string,
  environment = "production",
) {
  const db = getDb();
  db.prepare(
    `UPDATE deployments SET is_current = 0
     WHERE project_id = ? AND IFNULL(environment, 'production') = ?`,
  ).run(projectId, environment);
  db.prepare(
    `UPDATE deployments SET is_current = 1, environment = ?
     WHERE id = ? AND project_id = ?`,
  ).run(environment, deployId, projectId);
}

export function listProjects(includeArchived = false): ProjectRow[] {
  const db = getDb();
  if (includeArchived) {
    return db
      .prepare("SELECT * FROM projects ORDER BY updated_at DESC")
      .all() as ProjectRow[];
  }
  return db
    .prepare("SELECT * FROM projects WHERE archived = 0 ORDER BY updated_at DESC")
    .all() as ProjectRow[];
}

export type ProjectWithStats = ProjectRow & {
  deploy_count: number;
  last_deploy_at: string | null;
  last_deploy_status: string | null;
  last_deploy_cost: number | null;
};

/** Projects plus deploy count / latest deploy (for workset UI). */
export function listProjectsWithStats(
  includeArchived = false,
): ProjectWithStats[] {
  const db = getDb();
  const where = includeArchived ? "" : "WHERE p.archived = 0";
  return db
    .prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM deployments d WHERE d.project_id = p.id) AS deploy_count,
        (SELECT d.created_at FROM deployments d WHERE d.project_id = p.id ORDER BY d.created_at DESC LIMIT 1) AS last_deploy_at,
        (SELECT d.status FROM deployments d WHERE d.project_id = p.id ORDER BY d.created_at DESC LIMIT 1) AS last_deploy_status,
        (SELECT d.estimated_cost_usd FROM deployments d WHERE d.project_id = p.id ORDER BY d.created_at DESC LIMIT 1) AS last_deploy_cost
       FROM projects p
       ${where}
       ORDER BY p.updated_at DESC`,
    )
    .all() as ProjectWithStats[];
}

export function getProject(id: string): ProjectRow | undefined {
  return getDb().prepare("SELECT * FROM projects WHERE id = ?").get(id) as
    | ProjectRow
    | undefined;
}

export function getProjectByPath(path: string): ProjectRow | undefined {
  return getDb().prepare("SELECT * FROM projects WHERE path = ?").get(path) as
    | ProjectRow
    | undefined;
}

export function listDeployments(projectId: string): DeploymentRow[] {
  return getDb()
    .prepare(
      "SELECT * FROM deployments WHERE project_id = ? ORDER BY created_at DESC",
    )
    .all(projectId) as DeploymentRow[];
}

export function archiveProject(id: string) {
  getDb()
    .prepare("UPDATE projects SET archived = 1, updated_at = ? WHERE id = ?")
    .run(new Date().toISOString(), id);
}

/** Import .aft/state.json from a project directory into the workset if missing. */
export function migrateStateIfNeeded(input: {
  path: string;
  name: string;
  region: string;
  framework?: string;
  bucket?: string;
  distributionId?: string;
  domain?: string;
  projectId?: string;
}): ProjectRow {
  return upsertProject(input);
}
