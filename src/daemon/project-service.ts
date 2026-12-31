import type { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { listWorktrees } from "./git-worktree-service.js";
import type { WorktreeEntry } from "./git-worktree-service.js";

export interface GitInfo {
  available: boolean;
  branch?: string;
  defaultBranch?: string;
  remote?: string;
  dirty?: boolean;
  changedFiles?: number;
  lastCommit?: { hash: string; message: string; date?: string };
  status?: string;
  worktrees?: WorktreeEntry[];
}

export interface ContextInfo {
  agentsMd: boolean;
  skillsDir: boolean;
  skills: number;
  configFiles: string[];
  hasPackageJson: boolean;
  hasTests: boolean;
}

export interface ProjectStats {
  total: number;
  active: number;
  completed: number;
  failed: number;
}

function git(cwd: string, args: string[]): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
  } catch {
    return undefined;
  }
}

function getDefaultBranchName(projectPath: string): string | undefined {
  const remoteHead = git(projectPath, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
  if (remoteHead) {
    const branch = remoteHead.replace(/^refs\/remotes\/origin\//, "");
    if (branch) return branch;
  }
  for (const candidate of ["main", "master"]) {
    const local = git(projectPath, ["rev-parse", "--verify", candidate]);
    if (local) return candidate;
  }
  return undefined;
}

export function getGitInfo(projectPath: string): GitInfo {
  const inside = git(projectPath, ["rev-parse", "--is-inside-work-tree"]);
  if (inside !== "true") return { available: false };
  const branch = git(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const defaultBranch = getDefaultBranchName(projectPath);
  // Always report the default branch (main/master) for the projects page,
  // not the current branch. Agents work in isolated worktrees; the main
  // worktree should always show the base branch.
  const displayBranch = defaultBranch ?? branch ?? "(detached)";
  let remote: string | undefined;
  const remoteOut = git(projectPath, ["remote", "get-url", "origin"]);
  if (remoteOut) remote = redactRemote(remoteOut);
  const statusOut = git(projectPath, ["status", "--porcelain"]) ?? "";
  const statusLines = statusOut ? statusOut.split(/\r?\n/).filter(Boolean) : [];
  let lastCommit: GitInfo["lastCommit"];
  const logOut = git(projectPath, ["log", "-1", "--format=%H%n%s%n%cI"]);
  if (logOut) {
    const [hash, message, date] = logOut.split(/\r?\n/);
    if (hash) lastCommit = { hash, message: message ?? "", date };
  }
  return {
    available: true,
    branch: displayBranch,
    defaultBranch,
    remote,
    dirty: statusLines.length > 0,
    changedFiles: statusLines.length,
    lastCommit,
    status: statusLines.slice(0, 30).join("\n"),
  };
}

function redactRemote(url: string): string {
  // Strip credentials from https URLs like https://user:token@github.com/...
  return url.replace(/^(https?:\/\/)[^@/]+@/, "$1");
}

export function getContextInfo(projectPath: string, skillsRoot?: string): ContextInfo {
  const exists = (p: string): boolean => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  };
  const configCandidates = [
    "package.json",
    "tsconfig.json",
    "pyproject.toml",
    "requirements.txt",
    "Cargo.toml",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "Makefile",
    "Dockerfile",
    ".github",
  ];
  const configFiles = configCandidates.filter((f) => exists(path.join(projectPath, f)));
  const localSkillsDir = path.join(projectPath, ".opencode", "skills");
  const userSkillsDir = skillsRoot ?? path.join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".config", "opencode", "skills");
  let skills = 0;
  for (const dir of [localSkillsDir, userSkillsDir]) {
    if (exists(dir)) {
      try {
        skills += fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
      } catch {
        // ignore
      }
    }
  }
  const hasTests =
    exists(path.join(projectPath, "tests")) ||
    exists(path.join(projectPath, "test")) ||
    exists(path.join(projectPath, "__tests__")) ||
    (() => {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(projectPath, "package.json"), "utf8")) as {
          scripts?: Record<string, string>;
        };
        return Boolean(pkg.scripts && (pkg.scripts.test || pkg.scripts["test:unit"]));
      } catch {
        return false;
      }
    })();
  return {
    agentsMd: exists(path.join(projectPath, "AGENTS.md")) || exists(path.join(projectPath, ".opencode", "AGENTS.md")),
    skillsDir: exists(localSkillsDir),
    skills,
    configFiles,
    hasPackageJson: exists(path.join(projectPath, "package.json")),
    hasTests,
  };
}

export function getProjectStats(db: DatabaseSync, projectId: string): ProjectStats {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status IN ('queued','running','waiting','blocked') THEN 1 ELSE 0 END) AS active,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM tasks WHERE project_id = ?`,
    )
    .get(projectId) as { total?: number; active?: number; completed?: number; failed?: number } | undefined;
  return {
    total: Number(row?.total ?? 0),
    active: Number(row?.active ?? 0),
    completed: Number(row?.completed ?? 0),
    failed: Number(row?.failed ?? 0),
  };
}

export function getProject(db: DatabaseSync, id: string): any | undefined {
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
}

const ACTIVE_TASK_STATUSES = ["queued", "running", "waiting", "blocked"];

function pathBasename(p: string): string {
  const segments = p.split(/[\\/]/).filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : p;
}

export function getProjectDetail(db: DatabaseSync, id: string): any | undefined {
  const project = getProject(db, id);
  if (!project) return undefined;
  const stats = getProjectStats(db, id);
  const gitInfo = getGitInfo(project.path);
  const context = getContextInfo(project.path);
  const tasks = db
    .prepare("SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at DESC LIMIT 200")
    .all(id) as Array<{ id: string; status: string }>;
  if (gitInfo.available) {
    gitInfo.worktrees = listWorktrees(project.path);
    const worktreeRoot = path.join(project.path, ".quarterdeck", "worktrees");
    for (const entry of gitInfo.worktrees ?? []) {
      const base = pathBasename(entry.path);
      // Mark worktrees under .quarterdeck/worktrees/ as managed by Quarterdeck.
      const normalizedPath = path.normalize(entry.path);
      const normalizedRoot = path.normalize(worktreeRoot);
      entry.isQuarterdeck = normalizedPath.startsWith(normalizedRoot + path.sep) || normalizedPath === normalizedRoot;
      for (const task of tasks) {
        if (base === task.id) {
          entry.taskId = task.id;
          entry.active = ACTIVE_TASK_STATUSES.includes(task.status);
        }
      }
    }
  }
  return { project, stats, git: gitInfo, context, tasks };
}

export function deleteProject(db: DatabaseSync, id: string): boolean {
  const result = db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  return Number(result.changes ?? 0) > 0;
}

export function listProjectsWithGit(db: DatabaseSync): any[] {
  const projects = db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all() as Array<any>;
  return projects.map((p) => ({
    ...p,
    stats: getProjectStats(db, p.id),
    git: getGitInfo(p.path),
  }));
}
