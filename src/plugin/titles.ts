/** Pure helpers for deriving session titles without a model call. */

const SUBAGENT_TITLE_PREFIX = /^You are a subagent spawned by another session\.\s*/i;

function extractText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const record = part as Record<string, unknown>;
      if (record.type !== "text") continue;
      if (typeof record.text === "string" && record.text.trim()) return record.text;
    }
    return undefined;
  }
  if (content && typeof content === "object") {
    const record = content as Record<string, unknown>;
    if (typeof record.text === "string" && record.text.trim()) return record.text;
    if (typeof record.content === "string" && record.content.trim()) return record.content;
  }
  return undefined;
}

/**
 * Derive a compact title from the first user message. Returns undefined when no
 * user message has extractable, non-empty text. Strips the OpenCode subagent
 * preamble, collapses whitespace, takes the first line, and truncates to <=80
 * characters (appending an ellipsis when clipped).
 */
export function deriveTitleFromMessages(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const record = message as Record<string, unknown>;
    if (record.role !== "user") continue;
    const raw = extractText(record.content);
    if (raw === undefined) return undefined;
    const stripped = raw.replace(SUBAGENT_TITLE_PREFIX, "");
    const firstLine = stripped.split("\n")[0]!;
    const collapsed = firstLine.replace(/\s+/g, " ").trim();
    if (!collapsed) return undefined;
    if (collapsed.length > 80) return `${collapsed.slice(0, 79).trimEnd()}\u2026`;
    return collapsed;
  }
  return undefined;
}
