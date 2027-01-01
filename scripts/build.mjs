import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { execSync } from "node:child_process";

mkdirSync("dist", { recursive: true });

const common = {
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node24",
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
};

await build({ ...common, entryPoints: ["src/daemon/main.ts"], outfile: "dist/daemon.js" });
await build({ ...common, entryPoints: ["src/cli/main.ts"], outfile: "dist/cli.js" });
await build({
  ...common,
  entryPoints: ["src/plugin/plugin.ts"],
  outfile: "dist/plugin.js",
  external: ["@opencode/plugin"],
});

// Generate OpenCode agents config from src/plugin/agents.ts (single source of truth)
try {
  execSync("node scripts/generate-agents-config.mjs", { stdio: "inherit" });
} catch (error) {
  console.error("Warning: Failed to generate agents config:", error.message);
}

console.log("Build complete: dist/daemon.js, dist/cli.js, dist/plugin.js");
