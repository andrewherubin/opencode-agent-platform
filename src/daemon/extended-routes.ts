import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { getProjectDetail, deleteProject, listProjectsWithGit, getGitInfo, getContextInfo, getProject } from "./project-service.js";
import { getSettings, updateSettings } from "./settings-service.js";
import { checkForUpdate } from "./update-service.js";
import { getTimeseries } from "./metrics-service.js";
import { createTask } from "./task-service.js";
import type { LogService } from "./log-service.js";
import { createBugfixTask, getDiagnostic, listDiagnostics } from "./bugfix-service.js";
import { syncProjectGit } from "./git-worktree-service.js";
import { getGitHubContext } from "./github-service.js";
import { type LogLevel, type LogQuery, type LogRecord } from "../core/logger.js";

export interface ExtendedRouteContext {
  method: string;
  pathname: string;
  url: URL;
  version: string;
  logs?: LogService;
}

const VALID_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(payload), ...headers });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { code, message });
}

function parseOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function parseOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseOptionalLevel(value: unknown): LogLevel | undefined {
  const raw = parseOptionalString(value);
  if (!raw) return undefined;
  const normalized = raw.toLowerCase();
  return (VALID_LEVELS as readonly string[]).includes(normalized) ? (normalized as LogLevel) : undefined;
}

function parseLogQueryFromUrl(url: URL): LogQuery {
  const query: LogQuery = {};
  const since = parseOptionalNumber(url.searchParams.get("since"));
  if (since !== undefined) query.since = since;
  const until = parseOptionalNumber(url.searchParams.get("until"));
  if (until !== undefined) query.until = until;
  const level = parseOptionalLevel(url.searchParams.get("level"));
  if (level) query.level = level;
  const scope = parseOptionalString(url.searchParams.get("scope"));
  if (scope) query.scope = scope;
  const q = parseOptionalString(url.searchParams.get("q"));
  if (q) query.q = q;
  const limit = parseOptionalNumber(url.searchParams.get("limit"));
  query.limit = limit !== undefined ? Math.min(2000, Math.max(1, Math.floor(limit))) : 200;
  return query;
}

function readJson(req: IncomingMessage): Promise<any> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer | string) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

export async function handleExtendedRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  db: DatabaseSync,
  ctx: ExtendedRouteContext,
): Promise<boolean> {
  const { method, pathname, url } = ctx;
  const guard = (fn: string) => {
    if (!fs.existsSync(path.join(process.cwd(), "docs", fn))) return undefined;
    return path.join(process.cwd(), "docs", fn);
  };
  void guard;

  if (pathname === "/api/projects" && method === "GET") {
    sendJson(res, 200, { items: listProjectsWithGit(db) });
    return true;
  }

  if (pathname === "/api/projects/git-sync" && method === "POST") {
    const rows = db.prepare("SELECT id, name, path FROM projects ORDER BY updated_at DESC").all() as Array<{ id: string; name: string; path: string }>;
    const items = rows.map((project) => ({
      project: { id: project.id, name: project.name, path: project.path },
      result: syncProjectGit(project.path, db),
    }));
    sendJson(res, 200, { ok: true, items, details: items });
    return true;
  }

  if (pathname === "/api/settings" && method === "GET") {
    sendJson(res, 200, { settings: getSettings(db) });
    return true;
  }

  if (pathname === "/api/settings" && method === "PUT") {
    const body = await readJson(req);
    sendJson(res, 200, { settings: updateSettings(db, body && typeof body === "object" ? body : {}) });
    return true;
  }

  if (pathname === "/api/update/check" && method === "GET") {
    const info = await checkForUpdate(ctx.version);
    sendJson(res, 200, info);
    return true;
  }

  // --- Durable logs, diagnostics, and agent-driven bug fixes ---
  if (pathname === "/api/logs" && method === "GET") {
    if (!ctx.logs) {
      sendError(res, 503, "logs_unavailable", "Log service is not available");
      return true;
    }
    const query = parseLogQueryFromUrl(url);
    sendJson(res, 200, {
      items: ctx.logs.query(query),
      dir: ctx.logs.dir,
      level: ctx.logs.level,
      retentionDays: ctx.logs.retentionDays,
    });
    return true;
  }

  if (pathname === "/api/logs" && method === "POST") {
    if (!ctx.logs) {
      sendError(res, 503, "logs_unavailable", "Log service is not available");
      return true;
    }
    const body = await readJson(req);
    const rawRecords: unknown[] = Array.isArray(body?.records) ? body.records : Array.isArray(body) ? body : [body];
    const records = rawRecords
      .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry))
      .map((entry) => entry as Partial<LogRecord>);
    const count = ctx.logs.append(records);
    sendJson(res, 200, { ok: true, count });
    return true;
  }

  if (pathname === "/api/logs/stats" && method === "GET") {
    if (!ctx.logs) {
      sendError(res, 503, "logs_unavailable", "Log service is not available");
      return true;
    }
    sendJson(res, 200, { stats: ctx.logs.stats() });
    return true;
  }

  if (pathname === "/api/logs/export" && method === "GET") {
    if (!ctx.logs) {
      sendError(res, 503, "logs_unavailable", "Log service is not available");
      return true;
    }
    const query = parseLogQueryFromUrl(url);
    const bundle = ctx.logs.exportBundle(query);
    const download = url.searchParams.get("download") === "1";
    const headers: Record<string, string> = download
      ? { "content-disposition": `attachment; filename="quarterdeck-logs-${Date.now()}.json"` }
      : {};
    sendJson(res, 200, bundle, headers);
    ctx.logs.log("info", "logs", "logs.exported", "Exported log bundle", { count: bundle.items.length, query });
    return true;
  }

  if (pathname === "/api/diagnostics" && method === "GET") {
    const limit = parseOptionalNumber(url.searchParams.get("limit"));
    const items = listDiagnostics(db, limit !== undefined ? Math.min(500, Math.max(1, Math.floor(limit))) : 50);
    sendJson(res, 200, { items });
    return true;
  }

  const diagnosticMatch = pathname.match(/^\/api\/diagnostics\/([^/]+)$/);
  if (diagnosticMatch && method === "GET") {
    const diagnostic = getDiagnostic(db, decodeURIComponent(diagnosticMatch[1]));
    if (!diagnostic) {
      sendError(res, 404, "not_found", "Diagnostic not found");
      return true;
    }
    sendJson(res, 200, { diagnostic });
    return true;
  }

  if ((pathname === "/api/bugfix" || pathname === "/api/diagnostics/bugfix") && method === "POST") {
    if (!ctx.logs) {
      sendError(res, 503, "logs_unavailable", "Log service is not available");
      return true;
    }
    const body = await readJson(req);
    try {
      const result = createBugfixTask(
        db,
        ctx.logs,
        {
          title: parseOptionalString(body?.title),
          description: typeof body?.description === "string" ? body.description : undefined,
          since: parseOptionalNumber(body?.since),
          until: parseOptionalNumber(body?.until),
          level: parseOptionalLevel(body?.level),
          scope: parseOptionalString(body?.scope),
          q: parseOptionalString(body?.q),
          limit: parseOptionalNumber(body?.limit),
          projectPath: parseOptionalString(body?.projectPath),
          agent: parseOptionalString(body?.agent),
          createPR: body?.createPR === undefined ? true : body?.createPR !== false,
        },
        { version: ctx.version },
      );
      ctx.logs.log("info", "bugfix", "bugfix.created", "Created agent bugfix task", {
        diagnosticId: result.diagnostic.id,
        taskId: result.task.id,
        createPR: body?.createPR !== false,
      });
      sendJson(res, 201, { diagnostic: result.diagnostic, task: result.task });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("repo_not_found") || message.startsWith("not_a_git_repo")) {
        sendError(res, 400, message.split(":")[0], message);
        return true;
      }
      ctx.logs.log("error", "bugfix", "bugfix.failed", "Failed to create bugfix task", {}, error);
      sendError(res, 500, "bugfix_failed", message);
      return true;
    }
  }

  if (pathname === "/api/metrics/timeseries" && method === "GET") {
    const days = Number(url.searchParams.get("days") ?? 7) || 7;
    sendJson(res, 200, getTimeseries(db, days));
    return true;
  }

  // GitHub CI context endpoint - accepts project path directly for platform tool usage
  if (pathname === "/api/github/context" && method === "GET") {
    const projectPath = url.searchParams.get("projectPath");
    if (!projectPath) {
      sendError(res, 400, "bad_request", "Missing required parameter: projectPath");
      return true;
    }
    const github = await getGitHubContext(decodeURIComponent(projectPath));
    sendJson(res, 200, { github });
    return true;
  }

  const taskEventsMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/events$/);
  if (taskEventsMatch && method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? 300) || 300;
    const items = db
      .prepare("SELECT * FROM events WHERE aggregate_type = 'task' AND aggregate_id = ? ORDER BY created_at ASC LIMIT ?")
      .all(decodeURIComponent(taskEventsMatch[1]), limit);
    sendJson(res, 200, { items });
    return true;
  }

  const match = pathname.match(/^\/api\/projects\/([^/]+)(?:\/(scan|onboard|git-sync|github))?$/);
  if (match) {
    const projectID = decodeURIComponent(match[1]);
    const action = match[2];
    const project = getProject(db, projectID) as { id: string; name: string; path: string } | undefined;
    if (!project) {
      sendJson(res, 404, { code: "not_found", message: "Project not found" });
      return true;
    }
    if (!action && method === "GET") {
      sendJson(res, 200, getProjectDetail(db, projectID));
      return true;
    }
    if (action === "github" && method === "GET") {
      const github = await getGitHubContext(project.path);
      sendJson(res, 200, { github });
      return true;
    }
    if (action === "scan" && method === "POST") {
      sendJson(res, 200, getProjectDetail(db, projectID));
      return true;
    }
    if (action === "git-sync" && method === "POST") {
      const result = syncProjectGit(project.path, db);
      const detail = getProjectDetail(db, projectID);
      sendJson(res, 200, { ok: result.errors.length === 0, result, detail });
      return true;
    }
    if (action === "onboard" && method === "POST") {
      const body = await readJson(req);
      const mode = typeof body?.mode === "string" ? body.mode : "agent";
      if (mode === "local") {
        const applied: string[] = [];
        const docsDir = path.resolve(process.cwd(), "docs");
        const agentsSrc = path.join(docsDir, "AGENTS.slim.md");
        const agentsDst = path.join(project.path, "AGENTS.md");
        try {
          if (fs.existsSync(agentsSrc) && !fs.existsSync(agentsDst)) {
            fs.copyFileSync(agentsSrc, agentsDst);
            applied.push("AGENTS.md");
          }
        } catch { /* ignore */ }
        try {
          const skillsSrc = path.join(docsDir, "skills");
          const skillsDst = path.join(project.path, ".opencode", "skills");
          if (fs.existsSync(skillsSrc)) {
            fs.mkdirSync(skillsDst, { recursive: true });
            for (const entry of fs.readdirSync(skillsSrc, { withFileTypes: true })) {
              if (!entry.isDirectory()) continue;
              const from = path.join(skillsSrc, entry.name);
              const to = path.join(skillsDst, entry.name);
              fs.mkdirSync(to, { recursive: true });
              for (const child of fs.readdirSync(from)) {
                fs.copyFileSync(path.join(from, child), path.join(to, child));
              }
              applied.push(`.opencode/skills/${entry.name}`);
            }
          }
        } catch { /* ignore */ }
        sendJson(res, 200, { task: null, applied });
        return true;
      }
      const gitInfo = getGitInfo(project.path);
      const contextInfo = getContextInfo(project.path);
      const goal = [
        "Onboard this project into Quarterdeck (structured context setup).",
        "",
        "Do the following, in order:",
        "1. Inspect the repository structure, build/test commands, and conventions.",
        "2. If it is not a git repository, initialize git and make an initial commit if appropriate.",
        "3. Create or update a SLIM AGENTS.md at the repo root (short: purpose, stack, key paths, commands, rules; avoid duplicating docs).",
        "4. Create on-demand skills under .opencode/skills/<name>/SKILL.md only for knowledge that should not live in AGENTS.md.",
        "5. Do not change application code. Report files created/changed and verification.",
        "",
        `Current scan: git=${gitInfo.available ? "yes" : "no"}, agentsMd=${contextInfo.agentsMd ? "yes" : "no"}, skills=${contextInfo.skills}, configFiles=${contextInfo.configFiles.join(",") || "none"}`,
      ].join("\n");
      const task = createTask(db, {
        projectPath: project.path,
        goal,
        title: `Onboard project: ${project.name}`,
        agent: "orchestrator",
        policy: { kind: "onboarding" },
      });
      sendJson(res, 201, { task });
      return true;
    }
    if (!action && method === "DELETE") {
      const deleted = deleteProject(db, projectID);
      sendJson(res, 200, { ok: deleted });
      return true;
    }
  }

  return false;
}
