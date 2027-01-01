import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const configDir = process.env.OPENCODE_CONFIG_DIR || path.join(os.homedir(), ".config", "opencode");
const skillsTargetDir = path.join(configDir, "skills");
const skillsSourceDir = path.join(repoRoot, "docs", "skills");
const agentsSource = path.join(repoRoot, "docs", "AGENTS.slim.md");
const agentsTarget = path.join(configDir, "AGENTS.md");
const agentsConfigSource = path.join(repoRoot, ".opencode", "agents.jsonc");
const agentsConfigTarget = path.join(configDir, "agents.jsonc");

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function copySkillDir(srcDir, destDir) {
  ensureDir(destDir);
  const entries = readdirSync(srcDir);
  let filesCopied = 0;
  for (const entry of entries) {
    const src = path.join(srcDir, entry);
    const dest = path.join(destDir, entry);
    const st = statSync(src);
    if (st.isDirectory()) {
      filesCopied += copySkillDir(src, dest);
    } else if (st.isFile()) {
      copyFileSync(src, dest);
      filesCopied += 1;
    }
  }
  return filesCopied;
}

if (!existsSync(agentsSource)) {
  console.error(`Missing source: ${agentsSource}`);
  process.exit(1);
}
if (!existsSync(skillsSourceDir)) {
  console.error(`Missing source: ${skillsSourceDir}`);
  process.exit(1);
}
if (!existsSync(agentsConfigSource)) {
  console.error(`Missing source: ${agentsConfigSource}`);
  console.error("Run 'npm run build' first to generate agent profiles.");
  process.exit(1);
}

ensureDir(configDir);
ensureDir(skillsTargetDir);

copyFileSync(agentsSource, agentsTarget);

// Install agent profiles configuration
if (existsSync(agentsConfigSource)) {
  copyFileSync(agentsConfigSource, agentsConfigTarget);
}

const skillNames = readdirSync(skillsSourceDir)
  .filter((name) => statSync(path.join(skillsSourceDir, name)).isDirectory())
  .sort();

let totalFiles = 0;
for (const name of skillNames) {
  const src = path.join(skillsSourceDir, name);
  const dest = path.join(skillsTargetDir, name);
  totalFiles += copySkillDir(src, dest);
}

console.log("OpenCode config installed (idempotent).");
console.log(`  Config dir: ${configDir}`);
console.log(`  AGENTS.md:  ${agentsSource} -> ${agentsTarget}`);
console.log(`  agents.jsonc: ${agentsConfigSource} -> ${agentsConfigTarget}`);
console.log(`  Skills:     ${skillNames.length} skill(s), ${totalFiles} file(s) copied`);
for (const name of skillNames) {
  console.log(`    - ${name} -> ${path.join(skillsTargetDir, name)}`);
}
