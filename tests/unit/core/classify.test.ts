import { describe, expect, it } from "vitest";
import {
  analyzePrompt,
  estimateTokens,
  extractSubagentTask,
  modalityForFile,
  normalizeTaskText,
  selectAgent,
  SUBAGENT_PREFIX,
} from "../../../src/core/classify.js";

describe("extractSubagentTask", () => {
  it("strips the OpenCode subagent preamble", () => {
    const result = extractSubagentTask("You are a subagent spawned by another session.\nExplore the repo layout");
    expect(result.isSubagent).toBe(true);
    expect(result.taskText).toBe("Explore the repo layout");
  });

  it("leaves normal prompts untouched", () => {
    const result = extractSubagentTask("  fix the bug  ");
    expect(result.isSubagent).toBe(false);
    expect(result.taskText).toBe("fix the bug");
  });

  it("normalizes text for tool/child matching", () => {
    expect(normalizeTaskText("You are a subagent spawned by another session.\n  Explore   the repo\nlayout ")).toBe(
      "explore the repo layout",
    );
    expect("You are a subagent spawned by another session. x".startsWith(SUBAGENT_PREFIX.source)).toBe(false);
  });
});

describe("analyzePrompt task classification", () => {
  it("classifies coding prompts", () => {
    expect(analyzePrompt("Fix the TypeScript build error in src/app.ts").kind).toBe("coding");
    expect(analyzePrompt("Refactor this function:\n```ts\nconst a = (x: number) => x + 1\n```").kind).toBe("coding");
    expect(analyzePrompt("Write a Python script to parse access logs").kind).toBe("coding");
    expect(analyzePrompt("The tests fail, debug the exception in the API endpoint").kind).toBe("coding");
  });

  it("classifies reasoning prompts", () => {
    expect(analyzePrompt("Prove that the square root of 2 is irrational step by step").kind).toBe("reasoning");
    expect(analyzePrompt("Analyze the trade-offs of this architecture and estimate the complexity").kind).toBe("reasoning");
    expect(analyzePrompt("What is the root cause of the slowdown?").kind).toBe("reasoning");
  });

  it("classifies writing prompts", () => {
    expect(analyzePrompt("Write a friendly email to the team announcing the release").kind).toBe("writing");
    expect(analyzePrompt("Draft a blog post about our new caching layer").kind).toBe("writing");
  });

  it("classifies quick prompts", () => {
    expect(analyzePrompt("hi").kind).toBe("quick");
    expect(analyzePrompt("thanks!").kind).toBe("quick");
    expect(analyzePrompt("say OK").kind).toBe("quick");
    expect(analyzePrompt("what's the weather in Paris?").kind).toBe("quick");
  });

  it("does not route short knowledge questions as quick", () => {
    expect(analyzePrompt("Explain the difference between TCP and UDP").kind).toBe("general");
    expect(analyzePrompt("What is a monad?").kind).toBe("general");
  });

  it("detects vision when image files are attached", () => {
    const analysis = analyzePrompt("What is in this screenshot?", {
      files: [{ uri: "file:///tmp/screenshot.png", name: "screenshot.png" }],
    });
    expect(analysis.kind).toBe("vision");
    expect(analysis.requiredInputModalities).toEqual(["image"]);
    expect(analysis.signals.image).toBe(true);
  });

  it("uses subagent agent names as strong hints", () => {
    const explore = analyzePrompt("Look around the repository and report what you find", { subagentAgent: "explore" });
    expect(explore.kind).toBe("explore");
    const plan = analyzePrompt("Look around the repository", { subagentAgent: "plan" });
    expect(plan.kind).toBe("reasoning");
  });

  it("still classifies the content for a general subagent", () => {
    expect(analyzePrompt("Fix the bug in src/parser.ts", { subagentAgent: "general" }).kind).toBe("coding");
    expect(analyzePrompt("Prove the theorem by induction", { subagentAgent: "general" }).kind).toBe("reasoning");
    expect(analyzePrompt("Explore the codebase and list the modules", { subagentAgent: "general" }).kind).toBe("explore");
  });

  it("strips the subagent preamble before classifying", () => {
    const analysis = analyzePrompt("You are a subagent spawned by another session.\nWrite a TypeScript function that parses CSV", {
      subagentAgent: "general",
    });
    expect(analysis.isSubagent).toBe(true);
    expect(analysis.kind).toBe("coding");
    expect(analysis.taskText).toBe("Write a TypeScript function that parses CSV");
  });

  it("estimates prompt size and adds attachment overhead", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd".repeat(100))).toBe(100);
    const withFile = analyzePrompt("describe", { files: [{ uri: "a.pdf" }] });
    expect(withFile.estimatedTokens).toBeGreaterThan(estimateTokens("describe"));
  });

  it("builds a human-readable summary", () => {
    const analysis = analyzePrompt("Fix the bug in src/app.ts");
    expect(analysis.summary).toContain("coding");
    expect(analysis.summary).toContain("code");
  });

  it("detects multi-part requests with many bullet points", () => {
    const multiPart = analyzePrompt(`Fix these issues:
- declaring multiple attackers doesn't work
- UI bugs interrupt the game
- card database shows dual cards incorrectly
- keywords not shown properly
- pin mechanic is weak
- resource caps are strange
- breakthrough should be trample
- add haste mechanic
- vigilance is boring
- refit is not fun
- currencies command is weak
- leaders should not all have MV2
- doctrines need buff
- game should move faster
- UI needs improvements
- balance pass needed`);
    expect(multiPart.signals.multiPart).toBe(true);
    expect(multiPart.kind).toBe("coding"); // Still detects code content
  });

  it("does not flag single-item requests as multi-part", () => {
    const single = analyzePrompt("- Fix the bug in src/app.ts");
    expect(single.signals.multiPart).toBe(false);
  });

  it("detects numbered lists as multi-part", () => {
    const numbered = analyzePrompt(`Tasks:
1. First task
2. Second task
3. Third task
4. Fourth task
5. Fifth task`);
    expect(numbered.signals.multiPart).toBe(true);
  });
});

describe("selectAgent", () => {
  it("routes multi-part requests to orchestrator when hasProject is true", () => {
    const multiPartGoal = `Fix these issues:
- bug one
- bug two
- bug three
- bug four
- bug five`;
    expect(selectAgent(multiPartGoal, true)).toBe("orchestrator");
  });

  it("routes multi-part requests to general when hasProject is false", () => {
    const multiPartGoal = `Fix these issues:
- bug one
- bug two
- bug three
- bug four
- bug five`;
    expect(selectAgent(multiPartGoal, false)).toBe("general");
  });

  it("routes simple coding requests to coder", () => {
    expect(selectAgent("Fix the TypeScript error in src/app.ts", true)).toBe("coder");
  });

  it("routes reasoning to orchestrator", () => {
    expect(selectAgent("Analyze the trade-offs of this architecture", true)).toBe("orchestrator");
  });
});

describe("modalityForFile", () => {
  it("recognises data URIs", () => {
    expect(modalityForFile({ uri: "data:image/png;base64,AAAA" })).toBe("image");
    expect(modalityForFile({ uri: "data:application/pdf;base64,AAAA" })).toBe("pdf");
    expect(modalityForFile({ uri: "data:audio/mpeg;base64,AAAA" })).toBe("audio");
    expect(modalityForFile({ uri: "data:video/mp4;base64,AAAA" })).toBe("video");
    expect(modalityForFile({ uri: "data:text/plain;base64,AAAA" })).toBeUndefined();
  });

  it("recognises file extensions and ignores youtube links", () => {
    expect(modalityForFile({ uri: "file:///tmp/photo.JPG?v=2" })).toBe("image");
    expect(modalityForFile({ name: "report.pdf" })).toBe("pdf");
    expect(modalityForFile({ uri: "https://www.youtube.com/watch?v=abc" })).toBeUndefined();
    expect(modalityForFile({ uri: "https://example.com/page" })).toBeUndefined();
  });
});
