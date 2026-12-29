import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { runMigrations } from "../../../src/daemon/db.js";
import { MIGRATIONS } from "../../../src/daemon/migrations.js";

describe("migrations", () => {
  it("upgrades tasks.project_id to nullable while preserving project tasks and references", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(MIGRATIONS[0].sql);
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
      1,
      MIGRATIONS[0].name,
      Date.now(),
    );
    db.prepare(
      "INSERT INTO projects (id, name, path, settings, created_at, updated_at) VALUES (?, ?, ?, '{}', ?, ?)",
    ).run("p1", "proj", "/tmp/proj", 1, 1);
    db.prepare(
      `INSERT INTO tasks (id, project_id, root_task_id, title, goal, created_at, updated_at)
       VALUES ('t1', 'p1', 't1', 'old', 'old goal', 1, 1)`,
    ).run();
    db.prepare(
      "INSERT INTO sessions (id, task_id, status, started_at, updated_at) VALUES ('s1', 't1', 'completed', 1, 1)",
    ).run();

    runMigrations(db);

    const task = db.prepare("SELECT * FROM tasks WHERE id = 't1'").get() as { project_id: string | null; root_task_id: string | null };
    expect(task.project_id).toBe("p1");
    expect(task.root_task_id).toBe("t1");
    const session = db.prepare("SELECT * FROM sessions WHERE id = 's1'").get() as { task_id: string | null };
    expect(session.task_id).toBe("t1");

    db.prepare(
      `INSERT INTO tasks (id, project_id, root_task_id, title, goal, created_at, updated_at)
       VALUES ('t2', NULL, 't2', 'general', 'general goal', 2, 2)`,
    ).run();

    db.prepare("DELETE FROM projects WHERE id = 'p1'").run();
    const preserved = db.prepare("SELECT * FROM tasks WHERE id = 't1'").get() as { project_id: string | null };
    expect(preserved.project_id).toBeNull();
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
