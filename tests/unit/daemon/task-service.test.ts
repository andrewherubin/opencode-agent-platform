import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/daemon/db.js";
import {
  cancelTask,
  claimTask,
  canonicalizeProjectPath,
  createTask,
  ensureProject,
  handoff,
  readyTasks,
  taskTree,
  updateTaskStatus,
} from "../../../src/daemon/task-service.js";

describe("task service", () => {
  it("creates project and task", () => {
    const db = openDatabase(":memory:");
    const project = ensureProject(db, "/tmp/proj", "proj");
    expect(project.path).toBe("/tmp/proj");
    const task = createTask(db, { projectPath: "/tmp/proj", goal: "do thing", agent: "coder" });
    expect(task.status).toBe("queued");
    expect(task.project_id).toBe(project.id);
    expect(task.agent).toBe("coder");
  });

  it("handoff creates queued root task", () => {
    const db = openDatabase(":memory:");
    const task = handoff(db, { projectPath: "/tmp/proj2", goal: "handoff goal" });
    expect(task.status).toBe("queued");
    expect(task.agent).toBe("quick");
  });

  it("folds task worktree paths under their parent project", () => {
    const db = openDatabase(":memory:");
    const parent = ensureProject(db, "/tmp/proj", "proj");
    const folded = ensureProject(db, "/tmp/proj/.quarterdeck/worktrees/abc-123");
    expect(folded.id).toBe(parent.id);
    expect(folded.path).toBe("/tmp/proj");

    const win = "C:\\repos\\acme\\.quarterdeck\\worktrees\\def-456";
    const winFolded = ensureProject(db, win);
    expect(winFolded.path).toBe("C:\\repos\\acme");
  });

  it("assigns worktree-delegated tasks to the parent project", () => {
    const db = openDatabase(":memory:");
    const parent = ensureProject(db, "/tmp/proj");
    const task = createTask(db, {
      projectPath: "/tmp/proj/.quarterdeck/worktrees/abc-123",
      goal: "child work",
    });
    expect(task.project_id).toBe(parent.id);
  });

  it("canonicalizeProjectPath leaves non-worktree paths unchanged", () => {
    expect(canonicalizeProjectPath("/tmp/other")).toBe("/tmp/other");
    expect(canonicalizeProjectPath("/")).toBe("/");
    expect(canonicalizeProjectPath("")).toBe("");
    expect(canonicalizeProjectPath("/tmp/x/.quarterdeck")).toBe("/tmp/x/.quarterdeck");
  });

  it("creates a general task without a project", () => {
    const db = openDatabase(":memory:");
    const task = createTask(db, { goal: "say hi" });
    expect(task.project_id).toBeNull();
    expect(task.agent).toBe("quick");
    expect(readyTasks(db).map((t) => t.id)).toContain(task.id);
  });

  it("handoff without a project defaults to the general agent", () => {
    const db = openDatabase(":memory:");
    const task = handoff(db, { goal: "general goal" });
    expect(task.project_id).toBeNull();
    expect(task.agent).toBe("quick");
  });

  it("dependencies gate readiness", () => {
    const db = openDatabase(":memory:");
    const dep = createTask(db, { projectPath: "/tmp/p", goal: "dep" });
    const child = createTask(db, { projectPath: "/tmp/p", goal: "child", dependsOn: [dep.id] });
    expect(readyTasks(db, "/tmp/p").map((t) => t.id)).not.toContain(child.id);
    updateTaskStatus(db, dep.id, "completed");
    expect(readyTasks(db, "/tmp/p").map((t) => t.id)).toContain(child.id);
  });

  it("cancel cascades to children", () => {
    const db = openDatabase(":memory:");
    const parent = createTask(db, { projectPath: "/tmp/p2", goal: "parent" });
    const child = createTask(db, { projectPath: "/tmp/p2", goal: "child", parentTaskID: parent.id });
    cancelTask(db, parent.id);
    expect(getTaskStatus(db, parent.id)).toBe("cancelled");
    expect(getTaskStatus(db, child.id)).toBe("cancelled");
  });

  it("task tree returns descendants", () => {
    const db = openDatabase(":memory:");
    const root = createTask(db, { projectPath: "/tmp/p3", goal: "root" });
    createTask(db, { projectPath: "/tmp/p3", goal: "child", parentTaskID: root.id });
    const tree = taskTree(db, root.id);
    expect(tree.length).toBe(2);
  });

  it("follow-up tasks cannot be claimed while parent is running", () => {
    const db = openDatabase(":memory:");
    const parent = createTask(db, { projectPath: "/tmp/p4", goal: "parent task" });
    // Manually set parent to running status
    db.prepare("UPDATE tasks SET status = 'running' WHERE id = ?").run(parent.id);
    // Create a follow-up task with policy.followup = true
    db.prepare(
      `INSERT INTO tasks (id, project_id, parent_task_id, root_task_id, title, goal, status, priority, agent,
       scope, acceptance, budget, policy, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', 0, 'orchestrator', '[]', '[]', '{}', ?, ?, ?)`,
    ).run(
      "followup-123",
      parent.project_id,
      parent.id,
      parent.id,
      "follow-up",
      "continue parent work",
      JSON.stringify({ followup: true }),
      Date.now(),
      Date.now(),
    );
    // Should not be claimable while parent is running
    const claimed = claimTask(db, "followup-123");
    expect(claimed).toBeUndefined();
    // After parent completes, follow-up should be claimable
    updateTaskStatus(db, parent.id, "completed");
    const claimedAfter = claimTask(db, "followup-123");
    expect(claimedAfter).toBeDefined();
    expect(claimedAfter?.status).toBe("running");
  });
});

function getTaskStatus(db: any, id: string): string {
  const row = db.prepare("SELECT status FROM tasks WHERE id = ?").get(id) as { status?: string } | undefined;
  return row?.status ?? "";
}