import { describe, expect, it } from "vitest";
import { pruneRequestContext } from "../../../src/core/context.js";

const KEEP_RECENT_DEFAULT = 6;

describe("pruneRequestContext", () => {
  it("no-ops when under budget and returns the original messages array", () => {
    const messages = [
      { role: "user", content: "hello there" },
      { role: "assistant", content: "hi" },
    ];
    const request = { system: "you are a bot", messages, tools: {} };
    const result = pruneRequestContext(request, { budgetTokens: 10_000 });

    expect(result.pruned).toBe(false);
    expect(result.messages).toBe(messages);
    expect(result.afterTokens).toBe(result.beforeTokens);
    expect(result.truncatedParts).toBe(0);
  });

  it("truncates old tool-result payloads while keeping recent messages intact", () => {
    const oldPayload = "x".repeat(200_000);
    const messages = [
      {
        role: "assistant",
        content: [{ type: "tool-result", id: "t1", name: "read_file", result: { type: "json", value: oldPayload } }],
      },
      { role: "user", content: "hi" },
      { role: "assistant", content: "yo" },
      { role: "user", content: "again" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "once more" },
      { role: "assistant", content: "done" },
    ];
    const result = pruneRequestContext(
      { system: "you are a bot", messages: messages as any, tools: { read_file: { description: "read a file" } } },
      { budgetTokens: 10_000 },
    );

    expect(result.pruned).toBe(true);
    expect(result.truncatedParts).toBe(1);
    expect(result.messages).not.toBe(messages);

    // The last 6 (keepRecentMessages) messages are byte-for-byte the same references.
    for (let i = messages.length - KEEP_RECENT_DEFAULT; i < messages.length; i += 1) {
      expect(result.messages[i]).toBe(messages[i]);
    }

    // The truncated message is a new object; the preserved part keeps its structure.
    expect(result.messages[0]).not.toBe(messages[0]);
    const truncatedContent = (result.messages[0].content as unknown) as Array<Record<string, unknown>>;
    expect(truncatedContent).toHaveLength(1);
    expect(truncatedContent[0]).toMatchObject({
      type: "tool-result",
      id: "t1",
      name: "read_file",
      result: { type: "json", value: "[truncated ...]" },
    });

    // The original message object is never mutated.
    expect((messages[0].content as any)[0].result.value).toBe(oldPayload);

    // Large savings: well over budget before, within budget after.
    expect(result.beforeTokens).toBeGreaterThan(10_000);
    expect(result.afterTokens).toBeLessThanOrEqual(10_000);
    expect(result.beforeTokens - result.afterTokens).toBeGreaterThan(40_000);
  });

  it("keeps content tool-results as a valid array of Tool.Content parts", () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            id: "call-1",
            name: "read",
            result: {
              type: "content",
              value: [{ type: "text", text: "Read file foo, lines 1-999\n" + "x".repeat(200_000) }],
            },
          },
        ],
      },
      { role: "user", content: "hi" },
      { role: "assistant", content: "yo" },
      { role: "user", content: "again" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "more" },
      { role: "assistant", content: "done" },
    ];
    const result = pruneRequestContext({ messages: messages as any }, { budgetTokens: 10_000 });

    expect(result.pruned).toBe(true);
    const part = (result.messages[0].content as any)[0];
    expect(part.result.type).toBe("content");
    // ToolResult content values must stay an array of Tool.Content parts or
    // OpenCode fails parsing the history on the next model request.
    expect(Array.isArray(part.result.value)).toBe(true);
    expect(part.result.value).toEqual([{ type: "text", text: "[truncated ...]" }]);
    // Original message is never mutated.
    expect(Array.isArray((messages[0].content as any)[0].result.value)).toBe(true);
    expect((messages[0].content as any)[0].result.value[0].text.length).toBeGreaterThan(200_000);
  });

  it("truncates the largest payload first and only as much as needed", () => {
    const messages = [
      {
        role: "assistant",
        content: [
          { type: "tool-result", id: "a", name: "big", result: { type: "text", value: "a".repeat(100_000) } },
          { type: "tool-result", id: "b", name: "small", result: { type: "text", value: "b".repeat(40_000) } },
        ],
      },
      { role: "user", content: "hello" },
    ];
    const result = pruneRequestContext({ messages: messages as any }, { budgetTokens: 15_000, keepRecentMessages: 1 });

    expect(result.pruned).toBe(true);
    expect(result.truncatedParts).toBe(1);
    const content = (result.messages[0].content as unknown) as Array<Record<string, unknown>>;
    expect(content[0].result).toMatchObject({ value: "[truncated ...]" });
    expect(content[1].result).toMatchObject({ value: "b".repeat(40_000) });
  });

  it("truncates legacy { role: 'tool', content: string } messages", () => {
    const payload = "y".repeat(150_000);
    const messages = [
      { role: "tool", content: payload },
      { role: "user", content: "hi" },
      { role: "assistant", content: "yo" },
      { role: "user", content: "do" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "more" },
      { role: "assistant", content: "done" },
    ];
    const result = pruneRequestContext({ messages: messages as any }, { budgetTokens: 8000 });

    expect(result.pruned).toBe(true);
    expect(result.truncatedParts).toBe(1);
    expect(result.messages[0]).not.toBe(messages[0]);
    expect(result.messages[0].content).toBe("[truncated ...]");
    expect(messages[0].content).toBe(payload);
  });

  it("truncates legacy tool text parts ({ type: 'text', text })", () => {
    const messages = [
      { role: "tool", content: [{ type: "text", text: "z".repeat(120_000) }] },
      { role: "user", content: "hi" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "go" },
      { role: "assistant", content: "yes" },
      { role: "user", content: "again" },
      { role: "assistant", content: "done" },
    ];
    const result = pruneRequestContext({ messages: messages as any }, { budgetTokens: 8000 });

    expect(result.pruned).toBe(true);
    expect((result.messages[0].content as any)[0]).toMatchObject({ type: "text", text: "[truncated ...]" });
    // Original message untouched.
    expect((messages[0].content as any)[0].text).toBe("z".repeat(120_000));
  });

  it("disables pruning when budgetTokens is 0", () => {
    const messages = [
      {
        role: "assistant",
        content: [{ type: "tool-result", id: "t", name: "r", result: { type: "text", value: "z".repeat(300_000) } }],
      },
    ];
    const result = pruneRequestContext({ messages: messages as any }, { budgetTokens: 0 });

    expect(result.pruned).toBe(false);
    expect(result.messages).toBe(messages);
    expect(result.truncatedParts).toBe(0);
    expect(result.afterTokens).toBe(result.beforeTokens);
  });

  it("handles empty and invalid messages as a no-op", () => {
    expect(pruneRequestContext({}, { budgetTokens: 100 }).pruned).toBe(false);
    expect(pruneRequestContext({ messages: undefined }, { budgetTokens: 100 }).pruned).toBe(false);
    expect(pruneRequestContext({ messages: [] }, { budgetTokens: 100 }).pruned).toBe(false);
    expect(pruneRequestContext({ messages: "not-an-array" as any }, { budgetTokens: 100 }).pruned).toBe(false);
  });
});
