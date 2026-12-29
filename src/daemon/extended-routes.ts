import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { getProjectDetail, deleteProject, listProjectsWithGit, getGitInfo, getContextInfo, getProject } from "./project-service.js";
import { getSettings, updateSettings } from "./settings-service.js";
import { checkForUpdate } from "./update-service.js";
import { getTimeseries } from "./metrics-service.js";
import { createTask } from "./task-service.js";

export interface ExtendedRouteContext {
  method: string;
  pathname: string;
  url: URL;
  version: string;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(payload) });
  res.end(payload);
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

  if (pathname === "/api/metrics/timeseries" && method === "GET") {
    const days = Number(url.searchParams.get("days") ?? 7) || 7;
    sendJson(res, 200, getTimeseries(db, days));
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

  const match = pathname.match(/^\/api\/projects\/([^/]+)(?:\/(scan|onboard))?$/);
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
    if (action === "scan" && method === "POST") {
      sendJson(res, 200, getProjectDetail(db, projectID));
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
