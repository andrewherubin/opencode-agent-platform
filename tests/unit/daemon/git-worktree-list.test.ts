import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { openDatabase } from "../../../src/daemon/db.js";
import { createTask, ensureProject, updateTaskStatus } from "../../../src/daemon/task-service.js";
import type { WorktreeEntry } from "../../../src/daemon/git-worktree-service.js";
import { createTaskWorktree, listWorktrees } from "../../../src/daemon/git-worktree-service.js";
import { getProjectDetail } from "../../../src/daemon/project-service.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-wtlist-"));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n", "utf8");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "init"]);
  return dir;
}

function basename(p: string): string {
  const segments = p.split(/[\\/]/).filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : p;
}

describe("listWorktrees", () => {
  it("returns an empty list for a path that is not a git repo", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-wtlist-norepo-"));
    expect(listWorktrees(dir)).toEqual([]);
  });

  it("lists the main worktree with isMain and branch", () => {
    const repo = makeRepo();
    const entries = listWorktrees(repo);
    expect(entries).toHaveLength(1);
    expect(entries[0].isMain).toBe(true);
    expect(path.resolve(entries[0].path)).toBe(repo);
    expect(entries[0].branch).toBe("main");
    expect(entries[0].taskId).toBeUndefined();
    expect(entries[0].active).toBeUndefined();
  });

  it("marks detached worktrees", () => {
    const repo = makeRepo();
    const dir = path.join(os.tmpdir(), `qd-wtlist-detach-${process.pid}-${Date.now()}`);
    git(repo, ["worktree", "add", "--detach", dir]);
    const entries = listWorktrees(repo);
    const det = entries.find((w) => basename(w.path) === basename(dir));
    expect(det).toBeDefined();
    expect(det?.detached).toBe(true);
    expect(det?.branch).toBeUndefined();
  });
});

describe("project detail worktrees", () => {
  it("annotates task worktrees with taskId and active status", { timeout: 30000 }, () => {
    const db = openDatabase(":memory:");
    const repo = makeRepo();
    const project = ensureProject(db, repo, "proj");
    const task = createTask(db, { projectPath: repo, goal: "do work" });
    createTaskWorktree(repo, task.id, task.title);
    const detail = getProjectDetail(db, project.id);
    const worktrees: WorktreeEntry[] = detail?.git?.worktrees ?? [];
    expect(worktrees).toHaveLength(2);

    const taskEntry = worktrees.find((w) => basename(w.path) === task.id);
    expect(taskEntry).toBeDefined();
    expect(taskEntry?.taskId).toBe(task.id);
    expect(taskEntry?.active).toBe(true);
    expect(taskEntry?.branch).toMatch(/^task\//);
    expect(taskEntry?.isQuarterdeck).toBe(true);

    const mainEntry = worktrees.find((w) => w.isMain);
    expect(mainEntry?.taskId).toBeUndefined();
    expect(mainEntry?.active).toBeUndefined();
    expect(mainEntry?.isQuarterdeck).toBe(false);

    updateTaskStatus(db, task.id, "completed");
    const detail2 = getProjectDetail(db, project.id);
    const worktrees2: WorktreeEntry[] = detail2?.git?.worktrees ?? [];
    const taskEntry2 = worktrees2.find((w) => basename(w.path) === task.id);
    expect(taskEntry2?.taskId).toBe(task.id);
    expect(taskEntry2?.active).toBe(false);
    expect(taskEntry2?.isQuarterdeck).toBe(true);
  });

  it("marks only .quarterdeck/worktrees worktrees as isQuarterdeck", { timeout: 30000 }, () => {
    const db = openDatabase(":memory:");
    const repo = makeRepo();
    const project = ensureProject(db, repo, "proj");

    // Create a Quarterdeck worktree
    const task = createTask(db, { projectPath: repo, goal: "do work" });
    createTaskWorktree(repo, task.id, task.title);

    // Create a non-Quarterdeck worktree (simulate external worktree like OpenCode's)
    const externalDir = path.join(os.tmpdir(), `qd-external-wt-${process.pid}-${Date.now()}`);
    git(repo, ["worktree", "add", externalDir]);

    const detail = getProjectDetail(db, project.id);
    const worktrees: WorktreeEntry[] = detail?.git?.worktrees ?? [];

    const qdWorktree = worktrees.find((w) => basename(w.path) === task.id);
    expect(qdWorktree).toBeDefined();
    expect(qdWorktree?.isQuarterdeck).toBe(true);

    const externalWorktree = worktrees.find((w) => basename(w.path) === basename(externalDir));
    expect(externalWorktree).toBeDefined();
    expect(externalWorktree?.isQuarterdeck).toBe(false);
  });
});
