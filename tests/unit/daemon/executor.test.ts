import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/daemon/db.js";
import { Executor } from "../../../src/daemon/executor.js";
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

  it("fails instead of running in the main project path when worktree isolation fails", async () => {
    const db = openDatabase(":memory:");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-repo-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "ignore" });
      fs.writeFileSync(path.join(repo, "README.md"), "hello\n", "utf8");
      execFileSync("git", ["add", "README.md"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

      // Make main dirty so the old code would have fallen back to main; and also
      // block the worktree path so creation fails, triggering the safety guard.
      fs.writeFileSync(path.join(repo, "README.md"), "dirty\n", "utf8");

      const task = createTask(db, { goal: "do not touch main", projectPath: repo, agent: "coder" });
      const blockedPath = path.join(repo, ".quarterdeck", "worktrees", task.id);
      fs.mkdirSync(path.dirname(blockedPath), { recursive: true });
      fs.writeFileSync(blockedPath, "not a directory", "utf8");

      const seen: string[] = [];
      const executor = new Executor(db, {
        runner: async (input) => {
          seen.push(input.projectPath);
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
      });

      await executor.tick();

      expect(seen).toHaveLength(0);
      const updated = getTask(db, task.id);
      expect(updated?.status).toBe("failed");
      expect(String(updated?.result ?? "")).toContain("refusing to run in main project path");
      // Main worktree content remains untouched by the executor.
      expect(fs.readFileSync(path.join(repo, "README.md"), "utf8")).toBe("dirty\n");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
