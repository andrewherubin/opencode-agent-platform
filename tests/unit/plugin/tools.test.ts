import { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDaemonClient, resetDaemonClientForTests } from "../../../src/plugin/daemon-client.js";
import { registerPlatformTools } from "../../../src/plugin/tools.js";

function okJson(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as unknown as Response;
}

interface CapturedTool {
  name: string;
  input: unknown;
  execute: (input: unknown, context?: unknown) => Promise<{ output: unknown }>;
}

function register(): {
  tools: Map<string, CapturedTool>;
  fetch: ReturnType<typeof vi.fn>;
} {
  const tools = new Map<string, CapturedTool>();
  const fetchMock = vi.fn();
  resetDaemonClientForTests();
  getDaemonClient({ baseURL: "http://daemon.test", fetchImpl: fetchMock as unknown as typeof fetch });
  vi.stubGlobal("fetch", fetchMock);

  const ctx = {
    tool: {
      transform(cb: (editor: { add: (tool: CapturedTool) => void }) => void): void {
        cb({
          add(tool: CapturedTool) {
            tools.set(tool.name, tool);
          },
        });
      },
    },
  };
  registerPlatformTools(ctx as never, {
    projectPath: "/proj",
    taskIDForSession: (sid: string) => (sid === "ses-parent" ? "task-parent" : undefined),
  });
  return { tools, fetch: fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetDaemonClientForTests();
});

describe("platform_delegate (subagent delegation entry point)", () => {
  it("posts child tasks to the daemon with project, agent default, and parent task link", async () => {
    const { tools, fetch } = register();

    let id = 0;
    fetch.mockImplementation(async () => okJson({ task: { id: `t${++id}` } }));

    const delegate = tools.get("platform_delegate");
    expect(delegate).toBeDefined();

    const result = await delegate!.execute(
      {
        tasks: [{ goal: "implement feature", agent: "coder" }, { goal: "review it", dependsOn: ["t1"] }],
      },
      { sessionID: "ses-parent" },
    );

    expect(result).toEqual({ output: { taskIDs: ["t1", "t2"] } });
    expect(fetch).toHaveBeenCalledTimes(2);

    const [url1, init1] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url1).toBe("http://daemon.test/api/tasks");
    expect(init1.method).toBe("POST");
    const body1 = JSON.parse(String(init1.body));
    expect(body1).toMatchObject({
      projectPath: "/proj",
      goal: "implement feature",
      agent: "coder",
      parentTaskID: "task-parent",
    });
    expect(body1.dependsOn).toBeUndefined();

    const body2 = JSON.parse(String(fetch.mock.calls[1][1]!.body as string));
    expect(body2).toMatchObject({ goal: "review it", dependsOn: ["t1"], agent: "coder" });
  });

  it("defaults agent to coder when unspecified", async () => {
    const { tools, fetch } = register();
    fetch.mockImplementation(async () => okJson({ task: { id: "t9" } }));
    const delegate = tools.get("platform_delegate")!;
    await delegate.execute({ tasks: [{ goal: "no agent" }] }, { sessionID: "ses-other" });
    const body = JSON.parse(String((fetch.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.agent).toBe("coder");
    expect(body.parentTaskID).toBeUndefined();
  });

  it("returns empty taskIDs when the daemon returns no task ids", async () => {
    const { tools, fetch } = register();
    fetch.mockImplementation(async () => okJson({ ok: true }));
    const delegate = tools.get("platform_delegate")!;
    const result = await delegate.execute({ tasks: [{ goal: "x" }] }, {});
    expect(result).toEqual({ output: { taskIDs: [] } });
  });
});

describe("platform tool input schemas", () => {
  it("accepts omitted and null optional fields advertised as nullable", () => {
    const { tools } = register();
    const delegate = tools.get("platform_delegate")!;
    const decodeDelegate = Schema.decodeUnknownSync(delegate.input as never);
    expect(
      decodeDelegate({
        tasks: [{ goal: "x", title: null, agent: null, dependsOn: null, scope: null, acceptance: null, budget: null }],
      }),
    ).toMatchObject({ tasks: [{ goal: "x", title: null, agent: null, dependsOn: null }] });

    const wait = tools.get("platform_wait")!;
    const decodeWait = Schema.decodeUnknownSync(wait.input as never);
    expect(decodeWait({ taskIDs: ["t1"], timeoutMs: null })).toEqual({ taskIDs: ["t1"], timeoutMs: null });

    const finish = tools.get("platform_finish")!;
    const decodeFinish = Schema.decodeUnknownSync(finish.input as never);
    expect(decodeFinish({ status: "completed", taskID: null, summary: null })).toEqual({
      status: "completed",
      taskID: null,
      summary: null,
    });
    // Status is now optional to tolerate session resumption after interruptions.
    expect(decodeFinish({ taskID: "t1" })).toEqual({ taskID: "t1", status: undefined });
    expect(decodeFinish({})).toEqual({ status: undefined });
  });

  it("tolerates empty objects for FinishInput", () => {
    const { tools } = register();
    const finish = tools.get("platform_finish")!;
    const decodeFinish = Schema.decodeUnknownSync(finish.input as never);

    // Empty object should decode successfully with all fields undefined
    const result = decodeFinish({});
    expect(result).toEqual({ status: undefined, taskID: undefined, summary: undefined });
  });

  it("accepts partial inputs for FinishInput", () => {
    const { tools } = register();
    const finish = tools.get("platform_finish")!;
    const decodeFinish = Schema.decodeUnknownSync(finish.input as never);

    // Only taskID
    expect(decodeFinish({ taskID: "t1" })).toEqual({ taskID: "t1", status: undefined, summary: undefined });

    // Only status
    expect(decodeFinish({ status: "completed" })).toEqual({ status: "completed", taskID: undefined, summary: undefined });

    // Only summary
    expect(decodeFinish({ summary: "done" })).toEqual({ summary: "done", status: undefined, taskID: undefined });

    // taskID and summary without status
    expect(decodeFinish({ taskID: "t1", summary: "done" })).toEqual({
      taskID: "t1",
      summary: "done",
      status: undefined,
    });
  });
});

describe("platform_finish", () => {
  it("uses the linked task id when taskID is omitted", async () => {
    const { tools, fetch } = register();
    fetch.mockImplementation(async () => okJson({ task: { id: "task-parent", status: "completed" } }));
    const finish = tools.get("platform_finish")!;
    const result = await finish.execute({ status: "completed", summary: "done" }, { sessionID: "ses-parent" });
    expect(result).toEqual({ output: { task: { id: "task-parent", status: "completed" } } });
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://daemon.test/api/tasks/task-parent/status");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ status: "completed", result: { summary: "done" } });
  });

  it("throws when no taskID is provided and none is linked", async () => {
    const { tools } = register();
    const finish = tools.get("platform_finish")!;
    await expect(finish.execute({ status: "completed" }, { sessionID: "ses-other" })).rejects.toThrow(
      "platform_finish: taskID is required",
    );
  });

  it("defaults to completed status when omitted (tolerates interrupted sessions)", async () => {
    const { tools, fetch } = register();
    fetch.mockImplementation(async () => okJson({ task: { id: "task-x", status: "completed" } }));
    const finish = tools.get("platform_finish")!;
    // Omit status to simulate session resumption after interruption
    const result = await finish.execute({ taskID: "task-x", summary: "recovered" }, {});
    expect(result).toEqual({ output: { task: { id: "task-x", status: "completed" } } });
    const [, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ status: "completed", result: { summary: "recovered" } });
  });

  it("rejects invalid status values", async () => {
    const { tools } = register();
    const finish = tools.get("platform_finish")!;
    await expect(finish.execute({ taskID: "task-x", status: "running" as any }, {})).rejects.toThrow(
      'platform_finish: invalid status "running"',
    );
  });
});
