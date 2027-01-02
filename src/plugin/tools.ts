import { Schema } from "effect";

import { getDaemonClient } from "./daemon-client.js";

export interface PlatformToolsOptions {
  projectPath: string;
  /** Resolve the platform task tracked for an OpenCode session (used to link delegated child tasks). */
  taskIDForSession?: (sessionID: string) => string | undefined;
}

// Optional tool inputs accept omitted keys and explicit null: Effect's JSON Schema conversion
// advertises optional fields as nullable, so rejecting null would fail schema validation.
const optional = <S extends Schema.Constraint>(schema: S) => Schema.optionalKey(Schema.NullOr(schema));

const TaskSpec = Schema.Struct({
  goal: Schema.String,
  title: optional(Schema.String),
  agent: optional(Schema.String),
  scope: optional(Schema.Unknown),
  acceptance: optional(Schema.Unknown),
  dependsOn: optional(Schema.Array(Schema.String)),
  budget: optional(Schema.Unknown),
});

const DelegateInput = Schema.Struct({
  tasks: Schema.Array(TaskSpec),
});

const WaitInput = Schema.Struct({
  taskIDs: Schema.Array(Schema.String),
  timeoutMs: optional(Schema.Number),
});

// Status is optional to tolerate session resumption after interruptions (e.g., credit exhaustion).
// When omitted, defaults to "completed" to avoid schema validation failures on stale tool calls.
const FinishInput = Schema.Struct({
  taskID: optional(Schema.String),
  status: optional(Schema.Union([Schema.Literal("completed"), Schema.Literal("failed"), Schema.Literal("cancelled")])),
  summary: optional(Schema.String),
});

const StatusInput = Schema.Struct({
  taskID: Schema.String,
});

const CheckCiInput = Schema.Struct({
  projectPath: optional(Schema.String),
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
      execute: async (input: any, context?: any) => {
        const created: string[] = [];
        const sessionID = typeof context?.sessionID === "string" ? context.sessionID : undefined;
        const parentTaskID = sessionID ? options.taskIDForSession?.(sessionID) : undefined;
        for (const spec of input.tasks ?? []) {
          const res = await postJson("/api/tasks", {
            projectPath,
            goal: spec.goal,
            title: spec.title,
            agent: spec.agent ?? "coder",
            parentTaskID,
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
      execute: async (input: any, context?: any) => {
        const sessionID = typeof context?.sessionID === "string" ? context.sessionID : undefined;
        const taskID = input.taskID || (sessionID ? options.taskIDForSession?.(sessionID) : undefined);
        if (!taskID) throw new Error("platform_finish: taskID is required");
        // Status is optional; default to "completed" for backward compatibility with interrupted sessions.
        const status = input.status ?? "completed";
        if (status !== "completed" && status !== "failed" && status !== "cancelled") {
          throw new Error(`platform_finish: invalid status "${status}"`);
        }
        const res = await fetch(`${daemonBase()}/api/tasks/${taskID}/status`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status, result: { summary: input.summary } }),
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

    editor.add({
      name: "platform_check_ci",
      description: "Check CI workflow run status for a project. Returns recent GitHub Actions workflow runs with their status and conclusion. Use this to verify CI checks are passing before merging or completing tasks.",
      input: CheckCiInput,
      execute: async (input: any) => {
        const pathParam = input.projectPath ?? projectPath;
        const encoded = encodeURIComponent(pathParam);
        const data = await getJson(`/api/github/context?projectPath=${encoded}`);
        return { output: { github: data?.github } };
      },
    });
  });
}
