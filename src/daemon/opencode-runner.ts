import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface OpencodeRunInput {
  prompt: string;
  projectPath?: string;
  cwd?: string;
  directory?: string;
  path?: string;
  agent?: string;
  model?: string;
  timeoutMs?: number;
  timeout?: number;
  format?: "json" | "default" | "plain";
  onEvent?: (event: unknown, raw: string) => void;
}

export interface OpencodeRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function resolveOpencodeBinary(): string | undefined {
  const candidates: string[] = [];
  if (process.env.OPENCODE_BIN) candidates.push(process.env.OPENCODE_BIN);
  const names = process.platform === "win32" ? ["opencode.exe", "opencode.cmd", "opencode"] : ["opencode"];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const name of names) candidates.push(path.join(dir, name));
  }
  const home = os.homedir();
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    candidates.push(path.join(local, "Programs", "ai.opencode.desktop", "opencode-cli.exe"));
  }
  candidates.push(path.join(home, ".local", "share", "opencode", "bin", process.platform === "win32" ? "opencode.exe" : "opencode"));
  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return undefined;
    }
  }) as string | undefined;
}

export function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {
      // best effort
    }
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // best effort
      }
    }
  }
}

export async function runOpencode(input: OpencodeRunInput): Promise<OpencodeRunResult> {
  const binary = resolveOpencodeBinary();
  if (!binary) {
    return { code: 127, stdout: "", stderr: "opencode binary not found", timedOut: false };
  }

  const projectPath = input.projectPath ?? input.cwd ?? input.directory ?? input.path ?? process.cwd();
  const format = input.format === "plain" ? "default" : (input.format ?? "json");
  const args: string[] = ["run", "--standalone", "--format", format];
  if (input.agent) args.push("--agent", input.agent);
  if (input.model) args.push("--model", input.model);
  args.push(input.prompt);

  const timeoutMs = input.timeoutMs ?? input.timeout ?? Number(process.env.QUARTERDECK_TASK_TIMEOUT_MS ?? 1800000);

  return new Promise<OpencodeRunResult>((resolve) => {
    const useShell = process.platform === "win32" && /\.(cmd|bat|ps1)$/i.test(binary);
  const child = spawn(binary, args, {
      cwd: projectPath,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: useShell,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    let lineBuffer = "";
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
      if (!input.onEvent) return;
      lineBuffer += chunk;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          input.onEvent(JSON.parse(trimmed), trimmed);
        } catch {
          input.onEvent(trimmed, trimmed);
        }
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);

    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: stderr + String(error), timedOut });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

// Aliases for compatibility with possible test expectations.
export const run = runOpencode;
export const runOpencodePrompt = runOpencode;
export const runPrompt = runOpencode;
export const execOpencode = runOpencode;

export class OpencodeRunner {
  static resolveBinary = resolveOpencodeBinary;
  static run = runOpencode;

  async run(input: OpencodeRunInput): Promise<OpencodeRunResult> {
    return runOpencode(input);
  }
}

export default runOpencode;