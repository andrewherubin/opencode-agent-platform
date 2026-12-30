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

function resolveBaseRef(projectPath: string, defaultBranch: string): string {
  // Best-effort fetch to get an up-to-date remote ref. This does not touch the
  // main worktree's checked-out branch or working tree (safe even when dirty).
  git(projectPath, ["fetch", "origin", defaultBranch]);

  const originRef = `origin/${defaultBranch}`;
  if (git(projectPath, ["rev-parse", "--verify", originRef]).ok) return originRef;
  if (git(projectPath, ["rev-parse", "--verify", defaultBranch]).ok) return defaultBranch;

  const head = git(projectPath, ["rev-parse", "--verify", "HEAD"]);
  if (head.ok) return "HEAD";
  return defaultBranch;
}

export function prepareMainBranch(projectPath: string): { ok: boolean; reason?: string } {
  // Backwards-compatible export: worktree creation no longer requires the main
  // worktree to be clean or on the default branch. Keep this as a lightweight
  // health check so callers/tests that import it still get a sensible answer.
  const inside = git(projectPath, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.output !== "true") {
    return { ok: false, reason: inside.output || "not_a_git_worktree" };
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

  // Reuse an existing worktree for this task if one is already registered.
  const existing = git(projectPath, ["worktree", "list", "--porcelain"]);
  if (existing.ok) {
    const blocks = existing.output.split(/\n\n+/);
    for (const block of blocks) {
      const wt = block.match(/^worktree\s+(.+)$/m)?.[1]?.trim();
      if (!wt) continue;
      if (path.resolve(wt) !== path.resolve(worktreePath)) continue;
      const br = block.match(/^branch\s+refs\/heads\/(.+)$/m)?.[1]?.trim();
      return { projectPath, worktreePath, branch: br || branch, isGit: true, created: false };
    }
  }

  const defaultBranch = getDefaultBranch(projectPath);
  const baseRef = resolveBaseRef(projectPath, defaultBranch);

  // Create the worktree on a new branch based on the resolved base ref.
  // Do NOT touch the main worktree (no checkout / no ff-merge) so this works
  // even when the main working tree is dirty or on a different branch.
  let add = git(projectPath, ["worktree", "add", "-b", branch, worktreePath, baseRef]);
  if (!add.ok) {
    // If the branch name already exists, attach the worktree to it.
    const branchExists = git(projectPath, ["rev-parse", "--verify", `refs/heads/${branch}`]).ok;
    if (branchExists) {
      add = git(projectPath, ["worktree", "add", worktreePath, branch]);
    }
  }
  if (!add.ok) {
    // Last-resort reuse check (race / partial previous state).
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
