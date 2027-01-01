import { writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

/**
 * Generates OpenCode agents.jsonc from the canonical AGENT_PROFILES in src/plugin/agents.ts.
 * This ensures a single source of truth - changes to agent profiles only need to be made in one place.
 */

const sourceFile = path.join(repoRoot, "src", "plugin", "agents.ts");
const content = readFileSync(sourceFile, "utf8");

// Extract AGENT_PROFILES array from TypeScript source
const match = /export const AGENT_PROFILES:\s*readonly\s+AgentProfileDef\[\]\s*=\s*\[([\s\S]*?)\]\s*as\s*const;/m.exec(content);
if (!match) {
  console.error("Could not find AGENT_PROFILES in src/plugin/agents.ts");
  process.exit(1);
}

const profilesText = match[1];

// Parse individual profile objects
const profileRegex = /\{\s*name:\s*["']([^"']+)["'],\s*description:\s*["']([\s\S]*?)["'],\s*system:\s*["']([\s\S]*?)["'],\s*mode:\s*["']([^"']+)["'],\s*(?:tools:\s*\{[^}]*\},\s*)?permissions:\s*(\{[^}]*\})/g;
const profiles = [];

let profileMatch;
while ((profileMatch = profileRegex.exec(profilesText)) !== null) {
  const [, name, description, system, mode, permissionsText] = profileMatch;
  
  // Parse permissions object
  const permissions = {};
  const permMatches = permissionsText.match(/(\w+):\s*["'](\w+)["']/g);
  if (permMatches) {
    for (const perm of permMatches) {
      const [, key, value] = /(\w+):\s*["'](\w+)["']/.exec(perm);
      if (key && value) {
        permissions[key] = value;
      }
    }
  }
  
  profiles.push({
    name: name.trim(),
    description: description.trim(),
    system: system.trim().replace(/\n\s*/g, " "),
    mode: mode.trim(),
    permissions
  });
}

if (profiles.length === 0) {
  console.error("No profiles found in AGENT_PROFILES");
  process.exit(1);
}

const agentsConfig = {
  $schema: "https://opencode.ai/config.json",
  agents: {}
};

for (const profile of profiles) {
  agentsConfig.agents[profile.name] = {
    description: profile.description,
    system: profile.system,
    mode: profile.mode,
    ...(Object.keys(profile.permissions).length > 0 ? { permissions: profile.permissions } : {})
  };
}

const outputDir = path.join(repoRoot, ".opencode");
const outputPath = path.join(outputDir, "agents.jsonc");

writeFileSync(
  outputPath,
  JSON.stringify(agentsConfig, null, 2) + "\n",
  "utf8"
);

console.log(`Generated ${outputPath}`);
console.log(`  Agents: ${profiles.length} profiles`);
for (const profile of profiles) {
  console.log(`    - ${profile.name} (${profile.mode})`);
}
