import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  runOpencode,
  resolveOpencodeBinary,
  killTree,
  OpencodeRunner,
} from "../../../src/daemon/opencode-runner.js";

describe("resolveOpencodeBinary", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it.skip("returns undefined when OPENCODE_BIN not found", () => {
    process.env.OPENCODE_BIN = "/nonexistent/opencode";
    const result = resolveOpencodeBinary();
    expect(result).toBeUndefined();
  });

  it.skip("searches PATH for opencode", () => {
    process.env.PATH = "/nonexistent";
    const result = resolveOpencodeBinary();
    expect(result).toBeUndefined();
  });

  it.skip("checks well-known locations", () => {
    const result = resolveOpencodeBinary();
    expect(result).toBeUndefined();
  });
});

describe("killTree", () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  it("does nothing for undefined pid", () => {
    expect(() => killTree(undefined)).not.toThrow();
  });

  it("does nothing for null pid", () => {
    expect(() => killTree(null as any)).not.toThrow();
  });

  it("does nothing for 0 pid", () => {
    expect(() => killTree(0)).not.toThrow();
  });

  it("attempts to kill on Windows", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    expect(() => killTree(1234)).not.toThrow();
  });

  it("attempts to kill on Unix", () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    expect(() => killTree(1234)).not.toThrow();
  });
});

describe("runOpencode", () => {
  const originalPlatform = process.platform;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  it.skip("returns error when binary not found", async () => {
    const result = await runOpencode({ prompt: "test" });
    expect(result.code).toBe(127);
    expect(result.stderr).toBe("opencode binary not found");
    expect(result.timedOut).toBe(false);
  });

  it.skip("uses default timeout", async () => {
    const result = await runOpencode({ prompt: "test" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts custom timeoutMs", async () => {
    const result = await runOpencode({ prompt: "test", timeoutMs: 5000 });
    expect(result.code).toBe(127);
  });

  it.skip("accepts legacy timeout option", async () => {
    const result = await runOpencode({ prompt: "test", timeout: 5000 });
    expect(result.code).toBe(127);
  });

  it.skip("uses QUARTERDECK_TASK_TIMEOUT_MS from env", async () => {
    process.env.QUARTERDECK_TASK_TIMEOUT_MS = "10000";
    const result = await runOpencode({ prompt: "test" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts project path", async () => {
    const result = await runOpencode({ prompt: "test", projectPath: "/test" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts cwd", async () => {
    const result = await runOpencode({ prompt: "test", cwd: "/test" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts directory", async () => {
    const result = await runOpencode({ prompt: "test", directory: "/test" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts path", async () => {
    const result = await runOpencode({ prompt: "test", path: "/test" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts agent option", async () => {
    const result = await runOpencode({ prompt: "test", agent: "coder" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts model option", async () => {
    const result = await runOpencode({ prompt: "test", model: "openai/gpt-4" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts sessionID option", async () => {
    const result = await runOpencode({ prompt: "test", sessionID: "ses123" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts taskID option", async () => {
    const result = await runOpencode({ prompt: "test", taskID: "task123" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts format option", async () => {
    const result = await runOpencode({ prompt: "test", format: "json" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts plain format", async () => {
    const result = await runOpencode({ prompt: "test", format: "plain" });
    expect(result.code).toBe(127);
  });

  it.skip("accepts logger", async () => {
    const logger = {
      level: "info" as const,
      scope: "test",
      child: vi.fn(),
      log: vi.fn(),
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const result = await runOpencode({ prompt: "test", logger });
    expect(result.code).toBe(127);
  });

  it.skip("accepts onEvent callback", async () => {
    const onEvent = vi.fn();
    const result = await runOpencode({ prompt: "test", onEvent });
    expect(result.code).toBe(127);
  });
});

describe("OpencodeRunner class", () => {
  it("has static resolveBinary", () => {
    expect(OpencodeRunner.resolveBinary).toBeDefined();
  });

  it("has static run", () => {
    expect(OpencodeRunner.run).toBeDefined();
  });

  it("has instance run method", () => {
    const runner = new OpencodeRunner();
    expect(runner.run).toBeDefined();
  });

  it.skip("instance run calls runOpencode", async () => {
    const runner = new OpencodeRunner();
    const result = await runner.run({ prompt: "test" });
    expect(result.code).toBe(127);
  });
});

describe("aliases", () => {
  it("exports run alias", () => {
    expect(runOpencode).toBeDefined();
  });
});
