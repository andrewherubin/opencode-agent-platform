import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
      expect(seen[0].agent).toBe("general");
      expect(seen[0].prompt).toBe("general task");
      expect(getTask(db, task.id)?.status).toBe("completed");
    } finally {
      fs.rmSync(generalWorkspace, { recursive: true, force: true });
    }
  });
});
