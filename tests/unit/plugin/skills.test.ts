import { describe, expect, it } from "vitest";
import { SKILL_NAMES, SKILLS_DOCS_DIR, SKILLS_INSTALL_DIR, type SkillName } from "../../../src/plugin/skills.js";

describe("SKILL_NAMES", () => {
  it("exports all expected skill names", () => {
    expect(SKILL_NAMES).toContain("orchestration");
    expect(SKILL_NAMES).toContain("delegation-contract");
    expect(SKILL_NAMES).toContain("git-coordination");
    expect(SKILL_NAMES).toContain("review-changes");
    expect(SKILL_NAMES).toContain("codebase-map");
    expect(SKILL_NAMES).toContain("test-patterns");
  });

  it("has correct number of skills", () => {
    expect(SKILL_NAMES).toHaveLength(6);
  });

  it("contains only unique skill names", () => {
    const unique = new Set(SKILL_NAMES);
    expect(unique.size).toBe(SKILL_NAMES.length);
  });

  it("contains only string values", () => {
    SKILL_NAMES.forEach((name) => {
      expect(typeof name).toBe("string");
      expect(name.length).toBeGreaterThan(0);
    });
  });

  it("skill names do not contain spaces", () => {
    SKILL_NAMES.forEach((name) => {
      expect(name).not.toContain(" ");
    });
  });

  it("skill names are in kebab-case or single words", () => {
    SKILL_NAMES.forEach((name) => {
      expect(name).toMatch(/^[a-z]+(-[a-z]+)*$/);
    });
  });
});

describe("SkillName type", () => {
  it("accepts valid skill names", () => {
    const validNames: SkillName[] = [
      "orchestration",
      "delegation-contract",
      "git-coordination",
      "review-changes",
      "codebase-map",
      "test-patterns",
    ];
    expect(validNames).toHaveLength(6);
  });
});

describe("SKILLS_DOCS_DIR", () => {
  it("exports the correct directory path", () => {
    expect(SKILLS_DOCS_DIR).toBe("docs/skills");
  });

  it("is a relative path", () => {
    expect(SKILLS_DOCS_DIR.startsWith("/")).toBe(false);
    expect(SKILLS_DOCS_DIR).not.toMatch(/^[A-Z]:/);
  });
});

describe("SKILLS_INSTALL_DIR", () => {
  it("exports the correct install directory", () => {
    expect(SKILLS_INSTALL_DIR).toBe("skills");
  });

  it("is a relative path", () => {
    expect(SKILLS_INSTALL_DIR.startsWith("/")).toBe(false);
    expect(SKILLS_INSTALL_DIR).not.toMatch(/^[A-Z]:/);
  });
});

describe("skills module exports", () => {
  it("exports SKILL_NAMES as readonly array", () => {
    expect(Array.isArray(SKILL_NAMES)).toBe(true);
  });

  it("exports SKILLS_DOCS_DIR as string", () => {
    expect(typeof SKILLS_DOCS_DIR).toBe("string");
  });

  it("exports SKILLS_INSTALL_DIR as string", () => {
    expect(typeof SKILLS_INSTALL_DIR).toBe("string");
  });
});
