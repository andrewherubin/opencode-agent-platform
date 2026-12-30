import type { Plugin } from "@opencode/plugin";

function ensureSessionID(id: string): string {
  return id.startsWith("ses") ? id : `ses${id}`;
}

type Ctx = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0];

export interface TaskExecutorOptions {
  ctx: Ctx;
  projectPath: string;
  daemonBaseUrl: string;
  pollMs?: number;
  maxConcurrent?: number;
}

export class TaskExecutor {
  private readonly ctx: Ctx;
  private readonly projectPath: string;
  private readonly daemonBaseUrl: string;
  private readonly pollMs: number;
  private readonly maxConcurrent: number;
  private running = 0;
  private stopped = false;

  constructor(options: TaskExecutorOptions) {
    this.ctx = options.ctx;
    this.projectPath = options.projectPath;
    this.daemonBaseUrl = options.daemonBaseUrl.replace(/\/$/, "");
    this.pollMs = options.pollMs ?? 5000;
    this.maxConcurrent = options.maxConcurrent ?? 8;
  }

  start(): void {
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.tick();
      } catch {
        // best effort
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollMs));
    }
  }

  private async tick(): Promise<void> {
    if (this.running >= this.maxConcurrent) return;
    const url = `${this.daemonBaseUrl}/api/tasks/ready?projectPath=${encodeURIComponent(this.projectPath)}`;
    const res = await fetch(url);
    if (!res.ok) return;
    const data = (await res.json()) as { items?: Array<{ id: string; title?: string; goal: string; agent?: string | null }> };
    const items = data.items ?? [];
    for (const task of items) {
      if (this.running >= this.maxConcurrent) break;
      this.running += 1;
      void this.runTask(task).finally(() => {
        this.running = Math.max(0, this.running - 1);
      });
    }
  }

  private async runTask(task: { id: string; title?: string; goal: string; agent?: string | null }): Promise<void> {
    // claim
    const claimRes = await fetch(`${this.daemonBaseUrl}/api/tasks/${task.id}/claim`, { method: "POST" });
    if (!claimRes.ok) return;
    const claimed = (await claimRes.json()) as { task?: { id: string } };
    if (!claimed.task) return;

    const session = await (this.ctx as any).session.create({
      agent: task.agent ?? "orchestrator",
      title: task.title ?? task.goal.slice(0, 80),
      location: { directory: this.projectPath },
      metadata: { taskID: task.id },
    });

    const sessionId = session?.id ?? session?.data?.id;
    if (!sessionId) {
      await this.failTask(task.id, "session_create_failed");
      return;
    }

    const prompt = `Task: ${task.goal}\n\nWork in this repository. When done, report a concise summary: files changed, tests run, risks.`;
    try {
      const normalizedSessionID = ensureSessionID(sessionId);
      await (this.ctx as any).session.prompt({ sessionID: normalizedSessionID, text: prompt });
      await fetch(`${this.daemonBaseUrl}/api/tasks/${task.id}/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "completed" }),
      });
    } catch (error) {
      await this.failTask(task.id, String(error));
    }
  }

  private async failTask(taskId: string, reason: string): Promise<void> {
    try {
      await fetch(`${this.daemonBaseUrl}/api/tasks/${taskId}/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "failed", result: { reason } }),
      });
    } catch {
      // ignore
    }
  }
}
