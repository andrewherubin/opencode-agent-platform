import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const name = process.argv[2];
if (!name) {
  console.error("Usage: node scripts/dev-worktree.mjs <name>");
  process.exit(1);
}

const repoRoot = process.cwd();
const safe = name.replace(/[^a-zA-Z0-9._-]/g, "-");
const worktreeDir = path.join(repoRoot, ".quarterdeck", "worktrees", `dev-${safe}`);

if (fs.existsSync(worktreeDir)) {
  console.log(`Worktree already exists: ${worktreeDir}`);
  process.exit(0);
}

fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });
execFileSync("git", ["worktree", "add", "-b", `dev/${safe}`, worktreeDir], {
  cwd: repoRoot,
  stdio: "inherit",
});

console.log("");
console.log(`Created isolated dev worktree:`);
console.log(`  ${worktreeDir}`);
console.log("");
console.log("Open this folder in OpenCode / your editor to keep dev work out of your main checkout.");
EOF