import { build } from "esbuild";
import { mkdirSync } from "node:fs";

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
console.log("Build complete: dist/daemon.js, dist/cli.js, dist/plugin.js");
