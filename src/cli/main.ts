const DEFAULT_BASE_URL = process.env.AGENT_PLATFORM_URL || "http://127.0.0.1:4097";

type Json = Record<string, unknown>;

function out(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function fail(message: string, extra?: Json): never {
  console.error(JSON.stringify({ error: message, ...extra }));
  process.exit(1);
}

function usage(): string {
  return `agentos - opencode-agent-platform CLI

Usage:
  agentos daemon status
  agentos run "<prompt>" --project <path> [--agent <name>] [--model provider/model] [--wait]
  agentos task list [--project <path>] [--status <status>]
  agentos task show <id>
  agentos task cancel <id>
  agentos usage
  agentos alerts
  agentos ui
  agentos help

Environment:
  AGENT_PLATFORM_URL  Daemon base URL (default: http://127.0.0.1:4097)`;
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const url = `${DEFAULT_BASE_URL}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail("daemon_unreachable", { message, url: DEFAULT_BASE_URL });
  }

  const text = await res.text();
  let body: unknown = text;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      // keep raw text
    }
  }

  if (!res.ok) {
    fail("request_failed", {
      status: res.status,
      statusText: res.statusText,
      path,
      body,
    });
  }
  return body;
}

function parseFlags(argv: string[]): { _: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--wait") {
      flags.wait = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
      continue;
    }
    positional.push(arg);
  }
  return { _: positional, flags };
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTerminalStatus(status: string | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

async function cmdDaemonStatus(): Promise<void> {
  const health = await request("/api/health");
  out(health);
}

async function cmdRun(argv: string[]): Promise<void> {
  const { _, flags } = parseFlags(argv);
  const prompt = _[0];
  const project = asString(flags.project);
  const agent = asString(flags.agent);
  const model = asString(flags.model);
  const wait = flags.wait === true;

  if (!prompt) fail("missing_prompt", { usage: 'agentos run "<prompt>" --project <path> [--agent <name>] [--model provider/model] [--wait]' });
  if (!project) fail("missing_project", { usage: 'agentos run "<prompt>" --project <path> [--agent <name>] [--model provider/model] [--wait]' });

  const payload: Record<string, unknown> = {
    projectPath: project,
    goal: prompt,
  };
  if (agent) payload.agent = agent;
  if (model) payload.policy = { model };

  const created = (await request("/api/handoff", {
    method: "POST",
    body: JSON.stringify(payload),
  })) as Json;
  const task = (created.task ?? created) as Json;
  const taskId = asString(task.id);

  if (!wait || !taskId) {
    out(created);
    return;
  }

  // Poll until terminal.
  const pollMs = 1500;
  for (;;) {
    const current = (await request(`/api/tasks/${encodeURIComponent(taskId)}`)) as Json;
    const currentTask = (current.task ?? current) as Json;
    const status = asString(currentTask.status);
    if (isTerminalStatus(status)) {
      out(current);
      if (status !== "completed") process.exit(1);
      return;
    }
    await sleep(pollMs);
  }
}

async function cmdTaskList(argv: string[]): Promise<void> {
  const { flags } = parseFlags(argv);
  const project = asString(flags.project);
  const status = asString(flags.status);
  const params = new URLSearchParams();
  if (project) params.set("projectPath", project);
  if (status) params.set("status", status);
  const qs = params.toString();
  const body = await request(`/api/tasks${qs ? `?${qs}` : ""}`);
  out(body);
}

async function cmdTaskShow(argv: string[]): Promise<void> {
  const id = argv[0];
  if (!id) fail("missing_task_id", { usage: "agentos task show <id>" });
  const body = await request(`/api/tasks/${encodeURIComponent(id)}`);
  out(body);
}

async function cmdTaskCancel(argv: string[]): Promise<void> {
  const id = argv[0];
  if (!id) fail("missing_task_id", { usage: "agentos task cancel <id>" });
  const body = await request(`/api/tasks/${encodeURIComponent(id)}/cancel`, { method: "POST" });
  out(body);
}

async function cmdUsage(): Promise<void> {
  const body = await request("/api/usage/summary");
  out(body);
}

async function cmdAlerts(): Promise<void> {
  const body = await request("/api/alerts");
  out(body);
}

async function cmdUi(): Promise<void> {
  // Dashboard is served by the daemon at root.
  out({ url: DEFAULT_BASE_URL, dashboard: `${DEFAULT_BASE_URL}/` });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "help" || args[0] === "--help" || args[0] === "-h") {
    console.log(usage());
    process.exit(0);
  }

  const [a, b, ...rest] = args;
  const cmd = [a, b].filter(Boolean).join(" ");

  if (a === "daemon" && b === "status") {
    await cmdDaemonStatus();
    return;
  }
  if (a === "run") {
    await cmdRun(args.slice(1));
    return;
  }
  if (a === "task" && b === "list") {
    await cmdTaskList(rest);
    return;
  }
  if (a === "task" && b === "show") {
    await cmdTaskShow(rest);
    return;
  }
  if (a === "task" && b === "cancel") {
    await cmdTaskCancel(rest);
    return;
  }
  if (a === "usage") {
    await cmdUsage();
    return;
  }
  if (a === "alerts") {
    await cmdAlerts();
    return;
  }
  if (a === "ui") {
    await cmdUi();
    return;
  }

  fail("unknown_command", { command: cmd, usage: usage() });
}

void main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  fail("unexpected_error", { message });
});
