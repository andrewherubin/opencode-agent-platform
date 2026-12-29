import { Schema } from "effect";

import { getDaemonClient } from "./daemon-client.js";

export interface PlatformToolsOptions {
  projectPath: string;
}

const TaskSpec = Schema.Struct({
  goal: Schema.String,
  title: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.Unknown),
  acceptance: Schema.optional(Schema.Unknown),
  dependsOn: Schema.optional(Schema.Array(Schema.String)),
  budget: Schema.optional(Schema.Unknown),
});

const DelegateInput = Schema.Struct({
  tasks: Schema.Array(TaskSpec),
});

const WaitInput = Schema.Struct({
  taskIDs: Schema.Array(Schema.String),
  timeoutMs: Schema.optional(Schema.Number),
});

const FinishInput = Schema.Struct({
  taskID: Schema.String,
  status: Schema.Union([Schema.Literal("completed"), Schema.Literal("failed"), Schema.Literal("cancelled")]),
  summary: Schema.optional(Schema.String),
});

const StatusInput = Schema.Struct({
  taskID: Schema.String,
});

function daemonBase(): string {
  return getDaemonClient().baseURL;
}

async function postJson(path: string, body: unknown): Promise<any> {
  const res = await fetch(`${daemonBase()}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`daemon ${path} failed: ${res.status}`);
  return res.json();
}

async function getJson(path: string): Promise<any> {
  const res = await fetch(`${daemonBase()}${path}`);
  if (!res.ok) throw new Error(`daemon ${path} failed: ${res.status}`);
  return res.json();
}

export function registerPlatformTools(ctx: any, options: PlatformToolsOptions): void {
  const projectPath = options.projectPath;
  if (!ctx?.tool?.transform) return;

  void ctx.tool.transform((editor: any) => {
    editor.add({
      name: "platform_delegate",
      description:
        "Create one or more child tasks for the platform orchestrator. Returns task IDs. The platform scheduler runs them with appropriate agents and models.",
      input: DelegateInput,
      execute: async (input: any) => {
        const created: string[] = [];
        for (const spec of input.tasks ?? []) {
          const res = await postJson("/api/tasks", {
            projectPath,
            goal: spec.goal,
            title: spec.title,
            agent: spec.agent ?? "coder",
            scope: spec.scope,
            acceptance: spec.acceptance,
            dependsOn: spec.dependsOn,
            budget: spec.budget,
          });
          if (res?.task?.id) created.push(res.task.id);
        }
        return { output: { taskIDs: created } };
      },
    });

    editor.add({
      name: "platform_wait",
      description: "Wait for the given platform tasks to reach a terminal state. Returns their statuses and results.",
      input: WaitInput,
      execute: async (input: any) => {
        const ids: string[] = input.taskIDs ?? [];
        const timeoutMs = input.timeoutMs ?? 300_000;
        const deadline = Date.now() + timeoutMs;
        const results: Record<string, unknown> = {};
        while (Date.now() < deadline) {
          let allTerminal = true;
          for (const id of ids) {
            const res = await getJson(`/api/tasks/${id}`);
            const task = res?.task;
            results[id] = task;
            const status = task?.status;
            if (status !== "completed" && status !== "failed" && status !== "cancelled") {
              allTerminal = false;
            }
          }
          if (allTerminal) break;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        return { output: { tasks: results } };
      },
    });

    editor.add({
      name: "platform_finish",
      description: "Mark a platform task as completed/failed/cancelled with an optional summary.",
      input: FinishInput,
      execute: async (input: any) => {
        const res = await fetch(`${daemonBase()}/api/tasks/${input.taskID}/status`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: input.status, result: { summary: input.summary } }),
        });
        if (!res.ok) throw new Error(`platform_finish failed: ${res.status}`);
        const data = (await res.json()) as any;
        return { output: { task: data?.task } };
      },
    });

    editor.add({
      name: "platform_task_status",
      description: "Get the current status and result of a platform task.",
      input: StatusInput,
      execute: async (input: any) => {
        const data = await getJson(`/api/tasks/${input.taskID}`);
        return { output: { task: data?.task } };
      },
    });
  });
}
