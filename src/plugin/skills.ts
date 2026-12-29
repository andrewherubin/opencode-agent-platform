export const SKILL_NAMES = [
  "orchestration",
  "delegation-contract",
  "git-coordination",
  "review-changes",
  "codebase-map",
  "test-patterns",
] as const;

export type SkillName = (typeof SKILL_NAMES)[number];

/** Repo-relative source directory for skill definitions (each contains SKILL.md). */
export const SKILLS_DOCS_DIR = "docs/skills";

/** Default install target under the user's OpenCode config directory. */
export const SKILLS_INSTALL_DIR = "skills";
