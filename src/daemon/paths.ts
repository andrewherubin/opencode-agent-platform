import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Platform data directory (db, auth token, general workspace). */
export function platformHome(): string {
  if (process.env.AGENT_PLATFORM_HOME) return process.env.AGENT_PLATFORM_HOME;
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "quarterdeck");
  }
  return path.join(os.homedir(), ".local", "share", "quarterdeck");
}

/** Working directory for tasks that do not belong to a project. */
export function generalWorkspaceDir(home = platformHome()): string {
  return path.join(home, "general");
}

export function ensureGeneralWorkspaceDir(home = platformHome()): string {
  const dir = generalWorkspaceDir(home);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
