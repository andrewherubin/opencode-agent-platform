import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createTaskWorktree } from "../../../src/daemon/git-worktree-service.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-wt-"));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n", "utf8");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "init"]);
  return dir;
}

describe("git-worktree-service", () => {
  it("creates an isolated worktree even when the main worktree is dirty", () => {
    const repo = makeRepo();
    // Make the main worktree dirty; worktree creation must still succeed.
    fs.writeFileSync(path.join(repo, "README.md"), "dirty local change\n", "utf8");

    const info = createTaskWorktree(repo, "task-12345678", "Fix phone worktree");

    expect(info.isGit).toBe(true);
    expect(info.created).toBe(true);
    expect(info.error).toBeUndefined();
    expect(info.branch).toMatch(/^task\/task-123/);
    expect(info.worktreePath).not.toBe(repo);
    expect(fs.existsSync(info.worktreePath)).toBe(true);

    // The new worktree is on its own branch.
    const wtBranch = git(info.worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    expect(wtBranch).toBe(info.branch);

    // The main worktree remains on its original branch and keeps its dirty change.
    const mainBranch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
    expect(mainBranch).toBe("main");
    expect(fs.readFileSync(path.join(repo, "README.md"), "utf8")).toContain("dirty local change");

    // Cleanup worktree to avoid leaving temp git locks behind.
    git(repo, ["worktree", "remove", "--force", info.worktreePath]);
  });

  it("reuses an existing worktree for the same task", () => {
    const repo = makeRepo();
    const first = createTaskWorktree(repo, "task-abcdef12", "Same task");
    const second = createTaskWorktree(repo, "task-abcdef12", "Same task");

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.worktreePath).toBe(first.worktreePath);
    expect(second.branch).toBe(first.branch);

    git(repo, ["worktree", "remove", "--force", first.worktreePath]);
  });
});
