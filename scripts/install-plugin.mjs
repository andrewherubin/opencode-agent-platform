import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const built = path.resolve("dist/plugin.js");
if (!existsSync(built)) {
  console.error("dist/plugin.js is missing. Run `npm run build` first.");
  process.exit(1);
}
const pluginDir = process.env.OPENCODE_PLUGIN_DIR || path.join(os.homedir(), ".config", "opencode", "plugins");
mkdirSync(pluginDir, { recursive: true });
const target = path.join(pluginDir, "agent-platform.js");
copyFileSync(built, target);
console.log(`Installed agent-platform plugin to ${target}`);
