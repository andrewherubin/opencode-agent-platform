import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { spawn } from "node:child_process";
import {
  runOpencode,
  resolveOpencodeBinary,
  killTree,
  OpencodeRunner,
} from "../../../src/daemon/opencode-runner.js";

vi.mock("node:child_process");

describe("resolveOpencodeBinary", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("returns OPENCODE_BIN when set and exists", () => {
    // Mock fs.statSync to return a file
    const statSyncSpy = vi.spyOn(await import("node:fs"), "statSync").mockReturnValue({
      isFile: () => true,
    } as any);
    
    process.env.OPENCODE_BIN = "/custom/opencode";
    
    const result = resolveOpencodeBinary();
    
    expect(result).toBe("/custom/opencode");
    expect(statSyncSpy).toHaveBeenCalledWith("/custom/opencode");
    statSyncSpy.mockRestore();
  });

  it("returns undefined when OPENCODE_BIN set but file doesn't exist", () => {
    const statSyncSpy = vi.spyOn(await import("node:fs"), "statSync").mockImplementation(() => {
      throw new Error("File not found");
    });
    
    process.env.OPENCODE_BIN = "/nonexistent/opencode";
    
    const result = resolveOpencodeBinary();
    
    expect(result).toBeUndefined();
    statSyncSpy.mockRestore();
  });

  it("returns undefined when binary not found anywhere", () => {
    const statSyncSpy = vi.spyOn(await import("node:fs"), "statSync").mockImplementation(() => {
      throw new Error("Not found");
    });
    
    const homedirSpy = vi.spyOn(await import("node:os"), "homedir").mockReturnValue("/home/user");
    
    process.env.PATH = "/nonexistent";
    delete process.env.OPENCODE_BIN;
    
    const result = resolveOpencodeBinary();
    
    expect(result).toBeUndefined();
    statSyncSpy.mockRestore();
    homedirSpy.mockRestore();
  });

  it("checks well-known location on Windows", () => {
    const statSyncSpy = vi.spyOn(await import("node:fs"), "statSync").mockImplementation((path: any) => {
      const pathStr = String(path);
      if (pathStr.includes("ai.opencode.desktop")) {
        return { isFile: () => true } as any;
      }
      throw new Error("Not found");
    });
    
    const homedirSpy = vi.spyOn(await import("node:os"), "homedir").mockReturnValue("/home/user");
    
    const mockLocalAppData = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = "C:\\Users\\test\\AppData\\Local";
    delete process.env.OPENCODE_BIN;
    process.env.PATH = "/nonexistent";
    
    const result = resolveOpencodeBinary();
    
    expect(result).toBeDefined();
    
    process.env.LOCALAPPDATA = mockLocalAppData;
    statSyncSpy.mockRestore();
    homedirSpy.mockRestore();
  });

  it("checks well-known location on Unix", () => {
    const statSyncSpy = vi.spyOn(await import("node:fs"), "statSync").mockImplementation((path: any) => {
      const pathStr = String(path);
      if (pathStr.includes(".local/share/opencode")) {
        return { isFile: () => true } as any;
      }
      throw new Error("Not found");
    });
    
    const homedirSpy = vi.spyOn(await import("node:os"), "homedir").mockReturnValue("/home/user");
    
    delete process.env.OPENCODE_BIN;
    delete process.env.LOCALAPPDATA;
    process.env.PATH = "/nonexistent";
    
    const result = resolveOpencodeBinary();
    
    expect(result).toBeDefined();
    
    statSyncSpy.mockRestore();
    homedirSpy.mockRestore();
  });
});

describe("killTree", () => {
  const originalPlatform = process.platform;
  const mockSpawn = vi.mocked(spawn);

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mockSpawn.mockReturnValue({
      on: vi.fn(),
      unref: vi.fn(),
      pid: 1234,
      stdout: null,
      stderr: null,
      stdin: null,
      kill: vi.fn(),
    } as any);
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  it("does nothing for undefined pid", () => {
    expect(() => killTree(undefined)).not.toThrow();
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("does nothing for null pid", () => {
    expect(() => killTree(null as any)).not.toThrow();
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("does nothing for 0 pid", () => {
    expect(() => killTree(0)).not.toThrow();
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("spawns taskkill on Windows", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    
    killTree(1234);
    
    expect(mockSpawn).toHaveBeenCalledWith(
      "taskkill",
      ["/PID", "1234", "/T", "/F"],
      expect.objectContaining({
        stdio: "ignore",
        windowsHide: true,
        detached: false,
      })
    );
  });

  it("uses process.kill on Unix", () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    const mockKill = vi.spyOn(process, "kill").mockImplementation(() => undefined);
    
    killTree(1234);
    
    expect(mockKill).toHaveBeenCalledWith(-1234, "SIGKILL");
    mockKill.mockRestore();
  });

  it("falls back to individual kill if process group fails", () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    const mockKill = vi.spyOn(process, "kill")
      .mockImplementationOnce(() => {
        throw new Error("ESRCH");
      })
      .mockImplementationOnce(() => undefined);
    
    expect(() => killTree(1234)).not.toThrow();
    expect(mockKill).toHaveBeenCalledTimes(2);
    mockKill.mockRestore();
  });

  it("handles errors gracefully", () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    const mockKill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw new Error("Process not found");
    });
    
    expect(() => killTree(1234)).not.toThrow();
    mockKill.mockRestore();
  });
});

describe("runOpencode", () => {
  const originalPlatform = process.platform;
  const originalEnv = { ...process.env };
  const mockSpawn = vi.mocked(spawn);

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  it("returns error when binary not found", async () => {
    mockSpawn.mockReturnValue({} as any);
    
    const result = await runOpencode({ prompt: "test" });
    
    expect(result.code).toBe(127);
    expect(result.stderr).toBe("opencode binary not found");
    expect(result.timedOut).toBe(false);
  });

  it("uses default timeout when not specified", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    await runOpencode({ prompt: "test" });
    
    expect(mockSpawn).toHaveBeenCalled();
  });

  it("accepts custom timeoutMs", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    await runOpencode({ prompt: "test", timeoutMs: 5000 });
    
    expect(mockSpawn).toHaveBeenCalled();
  });

  it("accepts custom agent", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    await runOpencode({ prompt: "test", agent: "coder" });
    
    expect(mockSpawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(["--agent", "coder"]),
      expect.any(Object)
    );
  });

  it("accepts custom model", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    await runOpencode({ prompt: "test", model: "gpt-4" });
    
    expect(mockSpawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(["--model", "gpt-4"]),
      expect.any(Object)
    );
  });

  it("accepts sessionID", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    await runOpencode({ prompt: "test", sessionID: "session-123" });
    
    expect(mockSpawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(["--session", "session-123"]),
      expect.any(Object)
    );
  });

  it("uses projectPath as cwd", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    await runOpencode({ prompt: "test", projectPath: "/custom/path" });
    
    expect(mockSpawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        cwd: "/custom/path",
      })
    );
  });

  it("uses format option", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    await runOpencode({ prompt: "test", format: "plain" });
    
    expect(mockSpawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(["--format", "default"]),
      expect.any(Object)
    );
  });

  it("passes QUARTERDECK_TASK_ID when taskID provided", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    await runOpencode({ prompt: "test", taskID: "task-123" });
    
    expect(mockSpawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        env: expect.objectContaining({
          QUARTERDECK_TASK_ID: "task-123",
        }),
      })
    );
  });

  it("handles spawn error", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "error") cb(new Error("spawn failed"));
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    const result = await runOpencode({ prompt: "test" });
    
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("spawn failed");
  });

  it("handles non-zero exit code", async () => {
    const mockChild = {
      pid: 1234,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(1);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    const result = await runOpencode({ prompt: "test" });
    
    expect(result.code).toBe(1);
  });

  it("captures stdout and stderr", async () => {
    let stdoutCallback: ((data: string) => void) | undefined;
    let stderrCallback: ((data: string) => void) | undefined;
    
    const mockChild = {
      pid: 1234,
      stdout: {
        setEncoding: vi.fn(),
        on: vi.fn((event: string, cb: (data: string) => void) => {
          if (event === "data") stdoutCallback = cb;
        }),
      },
      stderr: {
        setEncoding: vi.fn(),
        on: vi.fn((event: string, cb: (data: string) => void) => {
          if (event === "data") stderrCallback = cb;
        }),
      },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    const promise = runOpencode({ prompt: "test" });
    
    stdoutCallback?.("output from stdout");
    stderrCallback?.("error from stderr");
    
    const result = await promise;
    
    expect(result.stdout).toContain("output from stdout");
    expect(result.stderr).toContain("error from stderr");
  });

  it("parses JSON events when onEvent provided", async () => {
    const onEvent = vi.fn();
    let stdoutCallback: ((data: string) => void) | undefined;
    
    const mockChild = {
      pid: 1234,
      stdout: {
        setEncoding: vi.fn(),
        on: vi.fn((event: string, cb: (data: string) => void) => {
          if (event === "data") stdoutCallback = cb;
        }),
      },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    const promise = runOpencode({ prompt: "test", onEvent });
    
    stdoutCallback?.('{"event": "test"}\n');
    
    await promise;
    
    expect(onEvent).toHaveBeenCalledWith({ event: "test" }, '{"event": "test"}');
  });

  it("handles non-JSON events when onEvent provided", async () => {
    const onEvent = vi.fn();
    let stdoutCallback: ((data: string) => void) | undefined;
    
    const mockChild = {
      pid: 1234,
      stdout: {
        setEncoding: vi.fn(),
        on: vi.fn((event: string, cb: (data: string) => void) => {
          if (event === "data") stdoutCallback = cb;
        }),
      },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn((event: string, cb: any) => {
        if (event === "close") cb(0);
      }),
    } as any;
    
    mockSpawn.mockReturnValue(mockChild);
    
    const promise = runOpencode({ prompt: "test", onEvent });
    
    stdoutCallback?.("plain text output\n");
    
    await promise;
    
    expect(onEvent).toHaveBeenCalledWith("plain text output", "plain text output");
  });
});

describe("OpencodeRunner class", () => {
  it("has static methods", () => {
    expect(OpencodeRunner.resolveBinary).toBeDefined();
    expect(OpencodeRunner.run).toBeDefined();
  });

  it("run method delegates to runOpencode", async () => {
    const mockRun = vi.spyOn(await import("../../../src/daemon/opencode-runner.js"), "runOpencode")
      .mockResolvedValue({
        code: 0,
        stdout: "test",
        stderr: "",
        timedOut: false,
      });
    
    const runner = new OpencodeRunner();
    const result = await runner.run({ prompt: "test" });
    
    expect(result.code).toBe(0);
    expect(mockRun).toHaveBeenCalledWith({ prompt: "test" });
    mockRun.mockRestore();
  });
});

describe("aliases", () => {
  it("provides backward compatibility aliases", async () => {
    const { run, runOpencodePrompt, runPrompt, execOpencode } = await import("../../../src/daemon/opencode-runner.js");
    
    expect(run).toBe(runOpencode);
    expect(runOpencodePrompt).toBe(runOpencode);
    expect(runPrompt).toBe(runOpencode);
    expect(execOpencode).toBe(runOpencode);
  });
});
