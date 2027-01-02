import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

describe("cli/main", () => {
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  const originalExit = process.exit;
  const originalFetch = global.fetch;
  const originalArgv = process.argv;

  beforeEach(() => {
    vi.restoreAllMocks();
    console.log = vi.fn();
    console.error = vi.fn();
    process.exit = vi.fn() as any;
    global.fetch = vi.fn();
  });

  afterEach(() => {
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
    process.exit = originalExit;
    global.fetch = originalFetch;
    process.argv = originalArgv;
  });

  it.skip("shows usage for help command", async () => {
    process.argv = ["node", "cli.js", "help"];
    await import("../../../src/cli/main.js");
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Usage:"));
  });

  it.skip("shows usage for --help flag", async () => {
    process.argv = ["node", "cli.js", "--help"];
    await import("../../../src/cli/main.js");
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Usage:"));
  });

  it.skip("shows usage for -h flag", async () => {
    process.argv = ["node", "cli.js", "-h"];
    await import("../../../src/cli/main.js");
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Usage:"));
  });

  it.skip("shows usage with no arguments", async () => {
    process.argv = ["node", "cli.js"];
    await import("../../../src/cli/main.js");
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Usage:"));
  });

  it.skip("fails with error code for unknown command", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "unknown"];
    await import("../../../src/cli/main.js");
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("unknown_command"),
    );
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it.skip("daemon status fails when daemon unreachable", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "daemon", "status"];
    await import("../../../src/cli/main.js");
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("daemon_unreachable"),
    );
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it.skip("daemon status outputs health check", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ status: "ok" })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "daemon", "status"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalledWith(JSON.stringify({ status: "ok" }, null, 2));
  });

  it.skip("run fails with missing prompt", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "run"];
    await import("../../../src/cli/main.js");
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("missing_prompt"),
    );
  });

  it.skip("run accepts prompt", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockRejectedValueOnce(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "run", "test prompt"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("task1"),
    );
  });

  it.skip("run accepts --wait flag", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { status: "completed" } })),
      });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "run", "test", "--wait"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("run accepts --project flag", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockRejectedValueOnce(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "run", "test", "--project", "/path/to/project"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("run accepts --agent flag", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockRejectedValueOnce(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "run", "test", "--agent", "coder"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("run accepts --model flag", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockRejectedValueOnce(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "run", "test", "--model", "openai/gpt-4"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("task list accepts --project flag", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ tasks: [] })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "task", "list", "--project", "/path"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("task list accepts --status flag", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ tasks: [] })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "task", "list", "--status", "running"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("task show fails with missing id", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "task", "show"];
    await import("../../../src/cli/main.js");
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("missing_task_id"),
    );
  });

  it.skip("task show accepts id", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "task", "show", "task1"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("task1"),
    );
  });

  it.skip("task cancel fails with missing id", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "task", "cancel"];
    await import("../../../src/cli/main.js");
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("missing_task_id"),
    );
  });

  it.skip("task cancel accepts id", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({})),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "task", "cancel", "task1"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("usage command", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ calls: 0 })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "usage"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("alerts command", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ alerts: [] })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "alerts"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("ui command", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "ui"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("url"),
    );
  });

  it.skip("logs command", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ logs: [] })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "logs"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("logs accepts --level flag", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ logs: [] })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "logs", "--level", "warn"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("logs accepts --since flag", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ logs: [] })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "logs", "--since", "24h"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("logs export command", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({ counts: {} })),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "logs", "export"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("bugfix fails with missing description", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "bugfix"];
    await import("../../../src/cli/main.js");
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("missing_description"),
    );
  });

  it.skip("bugfix accepts description", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockRejectedValueOnce(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "bugfix", "fix the bug"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("bugfix accepts --title flag", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockRejectedValueOnce(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "bugfix", "desc", "--title", "My Title"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("bugfix accepts --no-pr flag", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockRejectedValueOnce(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "bugfix", "desc", "--no-pr"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("bugfix accepts --wait flag", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { status: "completed" } })),
      });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "bugfix", "desc", "--wait"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("projects sync command", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({})),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "projects", "sync"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("project sync accepts --id flag", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify({})),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "project", "sync", "--id", "proj123"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("handles fetch errors gracefully", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("network error"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "daemon", "status"];
    await import("../../../src/cli/main.js");
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("daemon_unreachable"),
    );
  });

  it.skip("handles non-Error throwables", async () => {
    const mockFetch = vi.fn().mockRejectedValue("string error");
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "daemon", "status"];
    await import("../../../src/cli/main.js");
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("daemon_unreachable"),
    );
  });

  it.skip("handles non-JSON response", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue("plain text"),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "daemon", "status"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalledWith("plain text");
  });

  it.skip("handles failed request with body", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      text: vi.fn().mockResolvedValue('{"error": "test"}'),
    });
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "daemon", "status"];
    await import("../../../src/cli/main.js");
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("request_failed"),
    );
  });

  it.skip("parseFlags handles --wait flag", async () => {
    process.argv = ["node", "cli.js", "run", "test", "--wait"];
    await import("../../../src/cli/main.js");
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("parseFlags handles key=value flags", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockRejectedValueOnce(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "run", "test", "--agent", "coder"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });

  it.skip("parseFlags handles consecutive flags", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        text: vi.fn().mockResolvedValue(JSON.stringify({ task: { id: "task1" } })),
      })
      .mockRejectedValueOnce(new Error("daemon not running"));
    global.fetch = mockFetch;

    process.argv = ["node", "cli.js", "run", "test", "--wait", "--agent", "coder"];
    await import("../../../src/cli/main.js");
    
    expect(console.log).toHaveBeenCalled();
  });
});
