import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../../../src/daemon/api.js";
import { openDatabase } from "../../../src/daemon/db.js";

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

describe("task retry API", () => {
  it("retries a failed task via POST /api/tasks/:id/retry", async () => {
    const db = openDatabase(":memory:");
    // Create a task and mark it as failed
    const created = await call(db, "POST", "/api/tasks", { goal: "test task" });
    expect(created.status).toBe(201);
    const taskId = created.body.task.id;

    // Mark as failed
    const failed = await call(db, "POST", `/api/tasks/${taskId}/status`, { status: "failed", result: { reason: "test" } });
    expect(failed.status).toBe(200);
    expect(failed.body.task.status).toBe("failed");

    // Retry the task
    const retried = await call(db, "POST", `/api/tasks/${taskId}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.task.status).toBe("queued");
    expect(retried.body.task.result).toBeNull();
  });

  it("retries a cancelled task via POST /api/tasks/:id/retry", async () => {
    const db = openDatabase(":memory:");
    const created = await call(db, "POST", "/api/tasks", { goal: "test task" });
    expect(created.status).toBe(201);
    const taskId = created.body.task.id;

    // Cancel the task
    const cancelled = await call(db, "POST", `/api/tasks/${taskId}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.task.status).toBe("cancelled");

    // Retry the task
    const retried = await call(db, "POST", `/api/tasks/${taskId}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.task.status).toBe("queued");
  });

  it("returns 404 for retrying nonexistent task", async () => {
    const db = openDatabase(":memory:");
    const res = await call(db, "POST", "/api/tasks/nonexistent-id/retry");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("not_found");
  });

  it("returns 409 for retrying a task that is not in terminal state", async () => {
    const db = openDatabase(":memory:");
    const created = await call(db, "POST", "/api/tasks", { goal: "test task" });
    expect(created.status).toBe(201);
    const taskId = created.body.task.id;
    // Task is still in 'queued' status

    const res = await call(db, "POST", `/api/tasks/${taskId}/retry`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("not_retryable");
    expect(res.body.message).toContain("queued");
  });

  it("returns 409 for retrying a completed task", async () => {
    const db = openDatabase(":memory:");
    const created = await call(db, "POST", "/api/tasks", { goal: "test task" });
    expect(created.status).toBe(201);
    const taskId = created.body.task.id;

    // Complete the task
    const completed = await call(db, "POST", `/api/tasks/${taskId}/status`, { status: "completed" });
    expect(completed.status).toBe(200);

    // Try to retry
    const res = await call(db, "POST", `/api/tasks/${taskId}/retry`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("not_retryable");
  });

  it("retried task becomes ready to run", async () => {
    const db = openDatabase(":memory:");
    const created = await call(db, "POST", "/api/tasks", { goal: "test task" });
    expect(created.status).toBe(201);
    const taskId = created.body.task.id;

    // Fail and retry
    await call(db, "POST", `/api/tasks/${taskId}/status`, { status: "failed" });
    const retried = await call(db, "POST", `/api/tasks/${taskId}/retry`);
    expect(retried.status).toBe(200);

    // Check it's in ready queue
    const ready = await call(db, "GET", "/api/tasks/ready");
    expect(ready.status).toBe(200);
    const readyIds = ready.body.items.map((t: any) => t.id);
    expect(readyIds).toContain(taskId);
  });
});
