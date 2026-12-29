import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export interface WorktreeInfo {
  projectPath: string;
  worktreePath: string;
  branch: string;
  isGit: boolean;
  created: boolean;
  error?: string;
}

function git(cwd: string, args: string[]): { ok: boolean; output: string } {
  try {
    const output = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 20_000,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { ok: true, output: output.trim() };
  } catch (error: any) {
    const stderr = error?.stderr?.toString?.() ?? error?.message ?? String(error);
    return { ok: false, output: stderr.trim() };
  }
}

export function isGitRepo(projectPath: string): boolean {
  const inside = git(projectPath, ["rev-parse", "--is-inside-work-tree"]);
  return inside.ok && inside.output === "true";
}

export function getDefaultBranch(projectPath: string): string {
  const remoteHead = git(projectPath, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
  if (remoteHead.ok && remoteHead.output) {
    const branch = remoteHead.output.replace(/^refs\/remotes\/origin\//, "");
    if (branch) return branch;
  }
  for (const candidate of ["main", "master"]) {
    const local = git(projectPath, ["rev-parse", "--verify", candidate]);
    if (local.ok) return candidate;
  }
  const current = git(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return current.ok && current.output ? current.output : "main";
}

export function prepareMainBranch(projectPath: string): { ok: boolean; reason?: string } {
  const status = git(projectPath, ["status", "--porcelain"]);
  if (!status.ok) return { ok: false, reason: status.output };
  if (status.output.trim()) {
    return { ok: false, reason: "working_tree_dirty" };
  }
  const branch = git(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const defaultBranch = getDefaultBranch(projectPath);
  if (branch.ok && branch.output && branch.output !== defaultBranch) {
    const checkout = git(projectPath, ["checkout", defaultBranch]);
    if (!checkout.ok) return { ok: false, reason: checkout.output };
  }
  const fetch = git(projectPath, ["fetch", "origin", defaultBranch]);
  if (!fetch.ok) {
    // Fetch failures are non-fatal when offline; proceed with local state.
  }
  const merge = git(projectPath, ["merge", "--ff-only", `origin/${defaultBranch}`]);
  if (!merge.ok && fetch.ok) {
    return { ok: false, reason: merge.output };
  }
  return { ok: true };
}

export function createTaskWorktree(
  projectPath: string,
  taskID: string,
  title?: string,
): WorktreeInfo {
  if (!isGitRepo(projectPath)) {
    return {
      projectPath,
      worktreePath: projectPath,
      branch: "(no-git)",
      isGit: false,
      created: false,
    };
  }

  // Keep the worktree directory out of git status without modifying tracked files.
  try {
    const excludePath = path.join(projectPath, ".git", "info", "exclude");
    if (fs.existsSync(path.dirname(excludePath))) {
      let content = "";
      try { content = fs.readFileSync(excludePath, "utf8"); } catch { /* ignore */ }
      if (!content.split(/\r?\n/).some((line) => line.trim() === ".quarterdeck/")) {
        fs.appendFileSync(excludePath, (content.endsWith("\n") || content === "" ? "" : "\n") + ".quarterdeck/\n");
      }
    }
  } catch {
    // best effort
  }

  const worktreeRoot = path.join(projectPath, ".quarterdeck", "worktrees");
  fs.mkdirSync(worktreeRoot, { recursive: true });

  const safeTitle = (title ?? taskID).slice(0, 48).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  const branch = `task/${taskID.slice(0, 8)}${safeTitle ? `-${safeTitle}` : ""}`;
  const worktreePath = path.join(worktreeRoot, taskID);

  const prepare = prepareMainBranch(projectPath);
  if (!prepare.ok) {
    return {
      projectPath,
      worktreePath: projectPath,
      branch: "(main-dirty)",
      isGit: true,
      created: false,
      error: prepare.reason,
    };
  }

  const defaultBranch = getDefaultBranch(projectPath);
  const add = git(projectPath, ["worktree", "add", "-b", branch, worktreePath, defaultBranch]);
  if (!add.ok) {
    // Worktree may already exist from a previous run; reuse it.
    const reuse = git(projectPath, ["worktree", "list", "--porcelain"]);
    if (reuse.ok && reuse.output.includes(worktreePath)) {
      return { projectPath, worktreePath, branch, isGit: true, created: false };
    }
    return {
      projectPath,
      worktreePath: projectPath,
      branch: "(worktree-failed)",
      isGit: true,
      created: false,
      error: add.output,
    };
  }

  return { projectPath, worktreePath, branch, isGit: true, created: true };
}
