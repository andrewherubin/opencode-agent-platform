import { describe, expect, it } from "vitest";
import { deriveTitleFromMessages } from "../../../src/plugin/titles.js";

describe("deriveTitleFromMessages", () => {
  it("returns undefined for non-arrays", () => {
    expect(deriveTitleFromMessages(undefined)).toBeUndefined();
    expect(deriveTitleFromMessages(null)).toBeUndefined();
    expect(deriveTitleFromMessages({})).toBeUndefined();
  });

  it("uses plain string content from the first user message", () => {
    expect(
      deriveTitleFromMessages([
        { role: "assistant", content: "Hello!" },
        { role: "user", content: "Fix the bug in the router" },
      ]),
    ).toBe("Fix the bug in the router");
  });

  it("extracts text from parts arrays", () => {
    expect(
      deriveTitleFromMessages([
        {
          role: "user",
          content: [{ type: "image", url: "x.png" }, { type: "text", text: "Summarize this diagram" }],
        },
      ]),
    ).toBe("Summarize this diagram");
  });

  it("extracts text from object content ({ text } / { content })", () => {
    expect(deriveTitleFromMessages([{ role: "user", content: { text: "Review the PR" } }])).toBe(
      "Review the PR",
    );
    expect(deriveTitleFromMessages([{ role: "user", content: { content: "Deploy staging" } }])).toBe(
      "Deploy staging",
    );
  });

  it("strips the OpenCode subagent prefix", () => {
    expect(
      deriveTitleFromMessages([
        { role: "user", content: "You are a subagent spawned by another session.\nImplement a feature" },
      ]),
    ).toBe("Implement a feature");
  });

  it("collapses whitespace and takes the first line", () => {
    expect(
      deriveTitleFromMessages([{ role: "user", content: "  A   very\n  messy\nmessage here  " }]),
    ).toBe("A very");
  });

  it("truncates long text to 80 chars with an ellipsis", () => {
    const title = deriveTitleFromMessages([{ role: "user", content: "x".repeat(120) }]);
    expect(title).toBeDefined();
    expect(title!.length).toBeLessThanOrEqual(80);
    expect(title!.endsWith("\u2026")).toBe(true);
  });

  it("does not truncate text that fits within 80 chars", () => {
    const title = deriveTitleFromMessages([{ role: "user", content: "short title" }]);
    expect(title).toBe("short title");
  });

  it("returns undefined when the first user message has no text", () => {
    expect(deriveTitleFromMessages([{ role: "user", content: "" }])).toBeUndefined();
    expect(deriveTitleFromMessages([{ role: "user", content: "   " }])).toBeUndefined();
    expect(deriveTitleFromMessages([{ role: "user" }])).toBeUndefined();
  });

  it("returns undefined when only the subagent prefix is present", () => {
    expect(
      deriveTitleFromMessages([{ role: "user", content: "You are a subagent spawned by another session." }]),
    ).toBeUndefined();
  });

  it("returns undefined when there is no user message", () => {
    expect(deriveTitleFromMessages([{ role: "assistant", content: "hi" }])).toBeUndefined();
  });
});
