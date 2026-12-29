import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";

const destDir = path.resolve("build/node");
const dest = path.join(destDir, "node.exe");
if (existsSync(dest)) {
  console.log(`node.exe already prepared: ${dest}`);
  process.exit(0);
}

const candidates = [
  process.env.AGENT_PLATFORM_NODE,
  process.execPath,
  "C:/Program Files/nodejs/node.exe",
].filter(Boolean);

const source = candidates.find((p) => existsSync(p));
if (!source) {
  console.error("Could not find node.exe to bundle. Set AGENT_PLATFORM_NODE.");
  process.exit(1);
}

mkdirSync(destDir, { recursive: true });
copyFileSync(source, dest);
console.log(`Bundled node: ${source} -> ${dest}`);
