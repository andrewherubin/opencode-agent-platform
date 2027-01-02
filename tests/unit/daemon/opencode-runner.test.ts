import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { killTree, OpencodeRunner } from "../../../src/daemon/opencode-runner.js";

describe("killTree", () => {
  const originalPlatform = process.platform;
  let killSpy: any;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    if (killSpy) killSpy.mockRestore();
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

  it("uses process.kill with process group on Unix", () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
    
    killTree(1234);
    
    expect(killSpy).toHaveBeenCalledWith(-1234, "SIGKILL");
  });

  it("falls back to individual kill if process group fails", () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    killSpy = vi.spyOn(process, "kill")
      .mockImplementationOnce(() => {
        throw new Error("ESRCH");
      })
      .mockImplementationOnce(() => true);
    
    expect(() => killTree(1234)).not.toThrow();
    expect(killSpy).toHaveBeenCalledTimes(2);
  });

  it("handles errors gracefully", () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    killSpy = vi.spyOn(process, "kill")
      .mockImplementationOnce(() => {
        throw new Error("Process not found");
      })
      .mockImplementationOnce(() => true);
    
    expect(() => killTree(1234)).not.toThrow();
  });
});

describe("OpencodeRunner class", () => {
  it("has static methods", () => {
    expect(OpencodeRunner.resolveBinary).toBeDefined();
    expect(OpencodeRunner.run).toBeDefined();
  });

  it("instantiates correctly", () => {
    const runner = new OpencodeRunner();
    expect(runner.run).toBeDefined();
    expect(typeof runner.run).toBe("function");
  });
});

describe("aliases", () => {
  it("provides backward compatibility aliases", async () => {
    const { run, runOpencodePrompt, runPrompt, execOpencode, runOpencode } = await import("../../../src/daemon/opencode-runner.js");
    
    expect(run).toBe(runOpencode);
    expect(runOpencodePrompt).toBe(runOpencode);
    expect(runPrompt).toBe(runOpencode);
    expect(execOpencode).toBe(runOpencode);
  });
});
