import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { TaskExecutor } from "../../../src/plugin/task-executor.js";

const originalFetch = global.fetch;

describe("TaskExecutor", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    global.fetch = fetchMock as any;
    vi.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const mockCtx = {
    session: {
      create: vi.fn(),
      prompt: vi.fn(),
    },
  };

  const defaultOptions = {
    ctx: mockCtx as any,
    projectPath: "/test/project",
    daemonBaseUrl: "http://localhost:3000",
  };

  describe("constructor", () => {
    it("creates executor", () => {
      const executor = new TaskExecutor(defaultOptions);
      expect(executor).toBeDefined();
    });

    it("accepts custom pollMs", () => {
      const executor = new TaskExecutor({ ...defaultOptions, pollMs: 1000 });
      expect(executor).toBeDefined();
    });

    it("accepts custom maxConcurrent", () => {
      const executor = new TaskExecutor({ ...defaultOptions, maxConcurrent: 4 });
      expect(executor).toBeDefined();
    });
  });

  describe("start/stop", () => {
    it("starts polling", () => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ items: [] }) } as any);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);

      expect(fetchMock).toHaveBeenCalled();

      executor.stop();
    });

    it("stops polling", () => {
      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      executor.stop();
      expect(() => executor.stop()).not.toThrow();
    });
  });

  describe("task polling", () => {
    it("fetches ready tasks endpoint", () => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ items: [] }) } as any);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      executor.stop();

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/api/tasks/ready"),
      );
    });

    it("respects maxConcurrent limit", () => {
      const executor = new TaskExecutor({ ...defaultOptions, maxConcurrent: 1 });
      (executor as any).running = 1;
      executor.start();
      vi.advanceTimersByTime(5000);
      executor.stop();

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("task execution flow", () => {
    it.skip("claims and executes task", async () => {
      const task = { id: "task-1", title: "Test", goal: "Do something", agent: "coder" };

      fetchMock.mockImplementation(async (url: any) => {
        if (url.includes("/api/tasks/ready")) return { ok: true, json: async () => ({ items: [task] }) };
        if (url.includes("/claim")) return { ok: true, json: async () => ({ task }) };
        return { ok: true };
      });

      mockCtx.session.create.mockResolvedValue({ id: "ses123" } as any);
      mockCtx.session.prompt.mockResolvedValue(undefined);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(mockCtx.session.create).toHaveBeenCalledWith(
        expect.objectContaining({ agent: "coder", title: "Test" }),
      );
    });

    it.skip("handles claim failure", async () => {
      const task = { id: "task-1", goal: "Test", agent: "coder" };

      fetchMock.mockImplementation(async (url: any) => {
        if (url.includes("/api/tasks/ready")) return { ok: true, json: async () => ({ items: [task] }) };
        if (url.includes("/claim")) return { ok: false };
        return { ok: true };
      });

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(mockCtx.session.create).not.toHaveBeenCalled();
    });

    it.skip("handles session creation failure", async () => {
      const task = { id: "task-1", goal: "Test", agent: "coder" };

      fetchMock.mockImplementation(async (url: any) => {
        if (url.includes("/api/tasks/ready")) return { ok: true, json: async () => ({ items: [task] }) };
        if (url.includes("/claim")) return { ok: true, json: async () => ({ task }) };
        return { ok: true };
      });

      mockCtx.session.create.mockResolvedValue(null as any);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/api/tasks/task-1/status"),
        expect.objectContaining({ method: "POST", body: expect.stringContaining("failed") }),
      );
    });

    it.skip("normalizes session ID", async () => {
      const task = { id: "task-1", goal: "Test", agent: "coder" };

      fetchMock.mockImplementation(async (url: any) => {
        if (url.includes("/api/tasks/ready")) return { ok: true, json: async () => ({ items: [task] }) };
        if (url.includes("/claim")) return { ok: true, json: async () => ({ task }) };
        return { ok: true };
      });

      mockCtx.session.create.mockResolvedValue({ id: "123" } as any);
      mockCtx.session.prompt.mockResolvedValue(undefined);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(mockCtx.session.prompt).toHaveBeenCalledWith(
        expect.objectContaining({ sessionID: "ses123" }),
        expect.any(String),
      );
    });

    it.skip("preserves ses prefix in session ID", async () => {
      const task = { id: "task-1", goal: "Test", agent: "coder" };

      fetchMock.mockImplementation(async (url: any) => {
        if (url.includes("/api/tasks/ready")) return { ok: true, json: async () => ({ items: [task] }) };
        if (url.includes("/claim")) return { ok: true, json: async () => ({ task }) };
        return { ok: true };
      });

      mockCtx.session.create.mockResolvedValue({ id: "ses999" } as any);
      mockCtx.session.prompt.mockResolvedValue(undefined);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(mockCtx.session.prompt).toHaveBeenCalledWith(
        expect.objectContaining({ sessionID: "ses999" }),
        expect.any(String),
      );
    });

    it.skip("uses orchestrator agent when not specified", async () => {
      const task = { id: "task-1", goal: "Test" };

      fetchMock.mockImplementation(async (url: any) => {
        if (url.includes("/api/tasks/ready")) return { ok: true, json: async () => ({ items: [task] }) };
        if (url.includes("/claim")) return { ok: true, json: async () => ({ task }) };
        return { ok: true };
      });

      mockCtx.session.create.mockResolvedValue({ id: "ses123" } as any);
      mockCtx.session.prompt.mockResolvedValue(undefined);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(mockCtx.session.create).toHaveBeenCalledWith(
        expect.objectContaining({ agent: "orchestrator" }),
      );
    });

    it.skip("marks task completed on success", async () => {
      const task = { id: "task-1", goal: "Test" };

      fetchMock.mockImplementation(async (url: any) => {
        if (url.includes("/api/tasks/ready")) return { ok: true, json: async () => ({ items: [task] }) };
        if (url.includes("/claim")) return { ok: true, json: async () => ({ task }) };
        return { ok: true };
      });

      mockCtx.session.create.mockResolvedValue({ id: "ses123" } as any);
      mockCtx.session.prompt.mockResolvedValue(undefined);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/status"),
        expect.objectContaining({ body: expect.stringContaining("completed") }),
      );
    });

    it.skip("marks task failed on prompt error", async () => {
      const task = { id: "task-1", goal: "Test" };

      fetchMock.mockImplementation(async (url: any) => {
        if (url.includes("/api/tasks/ready")) return { ok: true, json: async () => ({ items: [task] }) };
        if (url.includes("/claim")) return { ok: true, json: async () => ({ task }) };
        return { ok: true };
      });

      mockCtx.session.create.mockResolvedValue({ id: "ses123" } as any);
      mockCtx.session.prompt.mockRejectedValue(new Error("prompt failed"));

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/status"),
        expect.objectContaining({ body: expect.stringContaining("failed") }),
      );
    });
  });

  describe("error handling", () => {
    it.skip("handles fetch errors gracefully", async () => {
      fetchMock.mockRejectedValue(new Error("network error"));

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(() => executor.stop()).not.toThrow();
    });

    it.skip("handles empty items array", async () => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ items: [] }) } as any);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(mockCtx.session.create).not.toHaveBeenCalled();
    });

    it.skip("handles non-ok response", async () => {
      fetchMock.mockResolvedValue({ ok: false } as any);

      const executor = new TaskExecutor(defaultOptions);
      executor.start();
      vi.advanceTimersByTime(5000);
      await vi.runAllTimersAsync();
      executor.stop();

      expect(mockCtx.session.create).not.toHaveBeenCalled();
    });
  });
});
