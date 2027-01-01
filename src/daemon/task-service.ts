import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { selectAgent } from "../core/classify.js";

export interface ProjectRow {
  id: string;
  name: string;
  path: string;
  settings: string;
  created_at: number;
  updated_at: number;
}

export interface TaskRow {
  id: string;
  project_id: string | null;
  parent_task_id: string | null;
  root_task_id: string | null;
  title: string;
  goal: string;
  status: string;
  priority: number;
  agent: string | null;
  scope: string;
  acceptance: string;
  budget: string;
  policy: string;
  result: string | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
  updated_at: number;
}

const WORKTREE_MARKER = "/.quarterdeck/worktrees/";

/**
 * Worktrees created by the daemon executor live under
 * `<project>/.quarterdeck/worktrees/<taskID>`. Tasks delegated from inside one
 * of those worktrees pass the worktree directory as their project path, which
 * used to register each worktree as its own project. Fold such paths back to
 * the owning project root so worktrees stay under their parent project.
 */
export function canonicalizeProjectPath(projectPath: string): string {
  const normalized = projectPath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf(WORKTREE_MARKER);
  // idx <= 0 means no marker (or the marker is at the very start), so there is
  // no owning project directory to fold into.
  if (idx <= 0) return projectPath;
  return projectPath.slice(0, idx);
}

export function ensureProject(db: DatabaseSync, projectPath: string, name?: string): ProjectRow {
  const canonicalPath = canonicalizeProjectPath(projectPath);
  const existing = db
    .prepare("SELECT * FROM projects WHERE path = ?")
    .get(canonicalPath) as unknown as ProjectRow | undefined;
  if (existing) return existing;
  const now = Date.now();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO projects (id, name, path, settings, created_at, updated_at)
     VALUES (?, ?, ?, '{}', ?, ?)`,
  ).run(id, name ?? canonicalPath.split(/[\\/]/).pop() ?? "project", canonicalPath, now, now);
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as unknown as ProjectRow;
}

export function createTask(
  db: DatabaseSync,
  input: {
    projectPath?: string;
    goal: string;
    title?: string;
    agent?: string;
    parentTaskID?: string;
    dependsOn?: string[];
    priority?: number;
    scope?: unknown;
    acceptance?: unknown;
    budget?: unknown;
    policy?: unknown;
  },
): TaskRow {
  const project = input.projectPath ? ensureProject(db, input.projectPath) : undefined;
  const now = Date.now();
  const id = randomUUID();
  const rootID = input.parentTaskID
    ? ((db.prepare("SELECT root_task_id, id FROM tasks WHERE id = ?").get(input.parentTaskID) as
        | { root_task_id: string | null; id: string }
        | undefined)?.root_task_id ??
      input.parentTaskID)
    : id;
  db.prepare(
    `INSERT INTO tasks
     (id, project_id, parent_task_id, root_task_id, title, goal, status, priority, agent,
      scope, acceptance, budget, policy, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    project?.id ?? null,
    input.parentTaskID ?? null,
    input.parentTaskID ? rootID : id,
    input.title ?? input.goal.slice(0, 80),
    input.goal,
    input.priority ?? 0,
    input.agent ?? selectAgent(input.goal, !!project),
    JSON.stringify(input.scope ?? {}),
    JSON.stringify(input.acceptance ?? {}),
    JSON.stringify(input.budget ?? {}),
    JSON.stringify(input.policy ?? {}),
    now,
    now,
  );
  if (input.dependsOn?.length) {
    const stmt = db.prepare(
      "INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id) VALUES (?, ?)",
    );
    for (const dep of input.dependsOn) stmt.run(id, dep);
  }
  return db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as unknown as TaskRow;
}

export function getTask(db: DatabaseSync, id: string): TaskRow | undefined {
  return db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as unknown as TaskRow | undefined;
}

export function listTasks(
  db: DatabaseSync,
  filter: { projectPath?: string; status?: string; rootTaskID?: string } = {},
): TaskRow[] {
  const clauses: string[] = [];
  const params: Array<string | number | null> = [];
  if (filter.projectPath) {
    const project = db
      .prepare("SELECT id FROM projects WHERE path = ?")
      .get(filter.projectPath) as { id: string } | undefined;
    if (!project) return [];
    clauses.push("project_id = ?");
    params.push(project.id);
  }
  if (filter.status) {
    clauses.push("status = ?");
    params.push(filter.status);
  }
  if (filter.rootTaskID) {
    clauses.push("root_task_id = ?");
    params.push(filter.rootTaskID);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return db
    .prepare(`SELECT * FROM tasks ${where} ORDER BY created_at ASC`)
    .all(...params) as unknown as TaskRow[];
}

export function updateTaskStatus(
  db: DatabaseSync,
  id: string,
  status: string,
  result?: unknown,
): TaskRow | undefined {
  const now = Date.now();
  const completed = status === "completed" || status === "failed" || status === "cancelled";
  db.prepare(
    `UPDATE tasks SET status = ?, result = COALESCE(?, result), started_at = COALESCE(started_at, ?),
     completed_at = CASE WHEN ? THEN ? ELSE completed_at END, updated_at = ? WHERE id = ?`,
  ).run(status, result !== undefined ? JSON.stringify(result) : null, now, completed ? 1 : 0, now, now, id);
  return getTask(db, id);
}

export function parsePolicy(task: TaskRow): Record<string, unknown> {
  try {
    const value = JSON.parse(task.policy || "{}");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function dismissTask(db: DatabaseSync, id: string): TaskRow | undefined {
  const task = getTask(db, id);
  if (!task) return undefined;
  const policy = { ...parsePolicy(task), dismissed: true, dismissedAt: Date.now() };
  const now = Date.now();
  db.prepare("UPDATE tasks SET policy = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(policy), now, id);
  return getTask(db, id);
}

/** Tasks created by the OpenCode plugin are tracked only, never executed by the daemon executor. */
export function isClaimable(task: TaskRow): boolean {
  return parsePolicy(task).origin !== "opencode";
}

export function claimTask(db: DatabaseSync, id: string): TaskRow | undefined {
  const task = getTask(db, id);
  if (!task || task.status !== "queued") return undefined;
  if (!isClaimable(task)) return undefined;
  if (!dependenciesSatisfied(db, id)) return undefined;
  // Follow-up tasks must wait for their parent to complete to avoid
  // concurrent execution in the same worktree/session.
  const policy = parsePolicy(task);
  if (policy.followup === true && task.parent_task_id) {
    const parent = db.prepare("SELECT status FROM tasks WHERE id = ?").get(task.parent_task_id) as
      | { status: string }
      | undefined;
    if (parent && parent.status === "running") return undefined;
  }
  const now = Date.now();
  db.prepare(
    "UPDATE tasks SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ? AND status = 'queued'",
  ).run(now, now, id);
  return getTask(db, id);
}

export function cancelTask(db: DatabaseSync, id: string): void {
  const now = Date.now();
  db.prepare("UPDATE tasks SET status = 'cancelled', completed_at = ?, updated_at = ? WHERE id = ?").run(
    now,
    now,
    id,
  );
  // cancel descendants
  const children = db.prepare("SELECT id FROM tasks WHERE parent_task_id = ?").all(id) as Array<{ id: string }>;
  for (const child of children) cancelTask(db, child.id);
}

export function dependenciesSatisfied(db: DatabaseSync, taskID: string): boolean {
  const deps = db
    .prepare("SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ?")
    .all(taskID) as Array<{ depends_on_task_id: string }>;
  for (const dep of deps) {
    const row = db.prepare("SELECT status FROM tasks WHERE id = ?").get(dep.depends_on_task_id) as
      | { status: string }
      | undefined;
    if (!row || row.status !== "completed") return false;
  }
  return true;
}

export function readyTasks(db: DatabaseSync, projectPath?: string): TaskRow[] {
  const tasks = listTasks(db, { projectPath, status: "queued" });
  return tasks.filter((t) => isClaimable(t) && dependenciesSatisfied(db, t.id));
}

export function taskTree(db: DatabaseSync, rootID: string): TaskRow[] {
  const result: TaskRow[] = [];
  const visit = (id: string): void => {
    const task = getTask(db, id);
    if (!task) return;
    result.push(task);
    const children = db
      .prepare("SELECT id FROM tasks WHERE parent_task_id = ? ORDER BY created_at")
      .all(id) as Array<{ id: string }>;
    for (const child of children) visit(child.id);
  };
  visit(rootID);
  return result;
}

export function handoff(
  db: DatabaseSync,
  input: { projectPath?: string; goal: string; title?: string; agent?: string; budget?: unknown },
): TaskRow {
  return createTask(db, {
    projectPath: input.projectPath,
    goal: input.goal,
    title: input.title,
    agent: input.agent ?? selectAgent(input.goal, !!input.projectPath),
    budget: input.budget,
  });
}

/**
 * Retry a failed or interrupted task by resetting it to queued status.
 * Clears the previous result so the task can run fresh.
 * Returns the updated task row, or undefined if the task doesn't exist or isn't retryable.
 */
export function retryTask(db: DatabaseSync, id: string): TaskRow | undefined {
  const task = getTask(db, id);
  if (!task) return undefined;
  // Only allow retrying tasks that are in a terminal state (failed, cancelled, or interrupted)
  if (task.status !== "failed" && task.status !== "cancelled" && task.status !== "interrupted") {
    return undefined;
  }
  const now = Date.now();
  db.prepare(
    "UPDATE tasks SET status = 'queued', result = NULL, started_at = NULL, completed_at = NULL, updated_at = ? WHERE id = ?",
  ).run(now, id);
  return getTask(db, id);
}
