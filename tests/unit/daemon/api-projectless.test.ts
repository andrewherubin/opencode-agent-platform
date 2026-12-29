import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../../../src/daemon/api.js";
import { openDatabase } from "../../../src/daemon/db.js";
import { generalWorkspaceDir } from "../../../src/daemon/paths.js";

async function call(
  db: ReturnType<typeof openDatabase>,
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as any;
  req.method = method;
  req.url = url;
  req.headers = { host: "127.0.0.1" };
  let status = 0;
  let payload = "";
  const res: any = {
    writeHead(code: number) {
      status = code;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) payload += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    },
  };
  await handleRequest(req, res, db, { startedAt: 0, home: "", version: "test" });
  return { status, body: payload ? JSON.parse(payload) : null };
}

describe("projectless API routes", () => {
  it("allows /api/run without a project and defaults to the general agent", async () => {
    const db = openDatabase(":memory:");
    const res = await call(db, "POST", "/api/run", { prompt: "hello" });
    expect(res.status).toBe(201);
    expect(res.body.task.project_id).toBeNull();
    expect(res.body.task.agent).toBe("general");
  });

  it("treats the general workspace path as no project", async () => {
    const db = openDatabase(":memory:");
    const res = await call(db, "POST", "/api/run", {
      projectPath: generalWorkspaceDir(),
      prompt: "hello",
    });
    expect(res.status).toBe(201);
    expect(res.body.task.project_id).toBeNull();
    expect(res.body.task.agent).toBe("general");
  });

  it("allows /api/tasks and /api/handoff without a project", async () => {
    const db = openDatabase(":memory:");
    const created = await call(db, "POST", "/api/tasks", { goal: "task goal" });
    expect(created.status).toBe(201);
    expect(created.body.task.project_id).toBeNull();
    expect(created.body.task.agent).toBe("general");

    const handoff = await call(db, "POST", "/api/handoff", { goal: "handoff goal", agent: "quick" });
    expect(handoff.status).toBe(201);
    expect(handoff.body.task.project_id).toBeNull();
    expect(handoff.body.task.agent).toBe("quick");

    const list = await call(db, "GET", "/api/tasks");
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);
  });
});
