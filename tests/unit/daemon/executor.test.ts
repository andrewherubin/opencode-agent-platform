import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/daemon/db.js";
import { Executor, recoverInterruptedTasks } from "../../../src/daemon/executor.js";
import { createTask, getTask } from "../../../src/daemon/task-service.js";

describe("executor", () => {
  it("runs general tasks in the general workspace", async () => {
    const db = openDatabase(":memory:");
    const generalWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "quarterdeck-general-"));
    try {
      const task = createTask(db, { goal: "general task" });
      const seen: Array<{ projectPath: string; agent?: string; prompt: string }> = [];
      const executor = new Executor(db, {
        generalWorkspace,
        runner: async (input) => {
          seen.push({ projectPath: input.projectPath, agent: input.agent, prompt: input.prompt });
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
      });

      await executor.tick();

      expect(seen).toHaveLength(1);
      expect(seen[0].projectPath).toBe(generalWorkspace);
      expect(seen[0].agent).toBe("quick");
      expect(seen[0].prompt).toBe("general task");
      expect(getTask(db, task.id)?.status).toBe("completed");
    } finally {
      fs.rmSync(generalWorkspace, { recursive: true, force: true });
    }
  });

  it("records structured failure details when recovery interrupts running tasks", () => {
    const db = openDatabase(":memory:");
    const project = createProject(db, "/tmp/recover-proj", "recover-proj");
    const task = createTask(db, { projectPath: "/tmp/recover-proj", goal: "interrupted work" });
    db.prepare("UPDATE tasks SET status = 'running', started_at = ? WHERE id = ?").run(Date.now(), task.id);
    db.prepare(
      `INSERT INTO sessions (id, task_id, agent, model_provider, model_id, status, started_at, updated_at)
       VALUES (?, ?, ?, NULL, NULL, 'active', ?, ?)`,
    ).run("session-1", task.id, "orchestrator", Date.now(), Date.now());

    const count = recoverInterruptedTasks(db);
    expect(count).toBe(1);

    const failed = getTask(db, task.id);
    expect(failed?.status).toBe("failed");
    const result = JSON.parse(failed?.result ?? "{}") as Record<string, unknown>;
    expect(result.reason).toBe("interrupted: daemon restarted");
    expect(typeof result.recoveredAt).toBe("number");
    expect(Array.isArray(result.interruptedSessions)).toBe(true);
    expect((result.interruptedSessions as Array<{ sessionID?: string }>).some((s) => s.sessionID === "session-1")).toBe(true);

    // A task.failed event must be persisted so the dashboard can explain the failure.
    const events = db
      .prepare("SELECT type, data FROM events WHERE aggregate_type = 'task' AND aggregate_id = ? ORDER BY created_at ASC")
      .all(task.id) as Array<{ type: string; data: string }>;
    const failedEvent = events.find((e) => e.type === "task.failed");
    expect(failedEvent).toBeDefined();
    const eventData = JSON.parse(failedEvent?.data ?? "{}") as Record<string, unknown>;
    expect(eventData.reason).toBe("interrupted: daemon restarted");
    expect(String(eventData.detail)).toContain("daemon");

    const session = db.prepare("SELECT status FROM sessions WHERE id = ?").get("session-1") as { status?: string } | undefined;
    expect(session?.status).toBe("interrupted");
    void project;
  });
});

function createProject(db: ReturnType<typeof openDatabase>, pathValue: string, name: string): { id: string } {
  const now = Date.now();
  db.prepare("INSERT INTO projects (id, name, path, settings, created_at, updated_at) VALUES (?, ?, ?, '{}', ?, ?)").run(
    "proj-" + pathValue,
    name,
    pathValue,
    now,
    now,
  );
  return { id: "proj-" + pathValue };
}
