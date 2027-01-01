import { estimateRequestTokens, type EstimateRequest } from "./estimate.js";

/**
 * Pure context-budget pruning for assembled requests. Real sessions re-send
 * 100k-300k tokens of accumulated history and tool output on every turn, so the
 * router trims the oldest tool-result payloads down to a small placeholder while
 * leaving the recent conversation tail (and all system/tools) untouched.
 */

export interface PruneContextOptions {
  /** Token budget for the assembled request. `<= 0` disables pruning. */
  budgetTokens: number;
  /** Number of trailing messages never touched. Defaults to 6. */
  keepRecentMessages?: number;
}

export interface PruneContextResult {
  pruned: boolean;
  /** The (possibly new) messages array. Original array is returned when nothing changed. */
  messages: Array<{ role?: string; content?: unknown }>;
  beforeTokens: number;
  afterTokens: number;
  truncatedParts: number;
}

interface MessageLike {
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}

const DEFAULT_KEEP_RECENT = 6;
const TRUNCATED_PLACEHOLDER = "[truncated ...]";
const TOOL_RESULT_TYPES = new Set(["json", "text", "error", "content"]);

/**
 * A tool-result with type "content" must carry an array of Tool.Content parts
 * (`{ type: "text", text }` / `{ type: "file", ... }`). Replacing its value with
 * a bare string produces an invalid request history that fails Effect Schema
 * validation on the next model drain and permanently breaks the session.
 */
function truncatedToolResultValue(type: string): unknown {
  if (type === "content") return [{ type: "text", text: TRUNCATED_PLACEHOLDER }];
  return TRUNCATED_PLACEHOLDER;
}

function stringifiedLength(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "string") return value.length;
  try {
    return JSON.stringify(value).length;
  } catch {
    return String(value).length;
  }
}

/** Payload size of a single truncatable content part (0 when not truncatable). */
function partPayloadSize(message: MessageLike, part: unknown): number {
  if (!part || typeof part !== "object") return 0;
  const record = part as Record<string, unknown>;
  if (record.type === "tool-result") {
    const result = record.result && typeof record.result === "object" ? (record.result as Record<string, unknown>) : {};
    const size = stringifiedLength(result.value);
    // Only count payloads meaningfully larger than the placeholder so already-
    // truncated parts are never re-selected (avoids a non-progressing loop).
    return size > TRUNCATED_PLACEHOLDER.length ? size : 0;
  }
  if (record.type === "text" && message.role === "tool" && typeof record.text === "string") {
    return record.text.length > TRUNCATED_PLACEHOLDER.length ? record.text.length : 0;
  }
  return 0;
}

/** Replace a single truncatable payload while preserving the surrounding shape. */
function truncatePart(message: MessageLike, part: unknown): unknown {
  if (!part || typeof part !== "object") return part;
  const record = part as Record<string, unknown>;
  if (record.type === "tool-result") {
    const result = record.result && typeof record.result === "object" ? (record.result as Record<string, unknown>) : {};
    const rawType = typeof result.type === "string" ? result.type : "text";
    const resultType = TOOL_RESULT_TYPES.has(rawType) ? rawType : "text";
    return {
      ...record,
      result: { type: resultType, value: truncatedToolResultValue(resultType) },
    };
  }
  if (record.type === "text" && message.role === "tool") {
    return { ...record, text: TRUNCATED_PLACEHOLDER };
  }
  return part;
}

interface TruncationTarget {
  messageIndex: number;
  partIndex: number | null;
  size: number;
}

/** Find the largest not-yet-truncated payload among messages before `end` (exclusive). */
function findLargestTruncatable(working: MessageLike[], end: number): TruncationTarget | undefined {
  let best: TruncationTarget | undefined;
  for (let index = 0; index < end; index += 1) {
    const message = working[index];
    if (!message) continue;
    if (typeof message.content === "string") {
      if (message.role === "tool" && message.content.length > TRUNCATED_PLACEHOLDER.length) {
        const size = message.content.length;
        if (!best || size > best.size) best = { messageIndex: index, partIndex: null, size };
      }
      continue;
    }
    if (!Array.isArray(message.content)) continue;
    for (let partIndex = 0; partIndex < message.content.length; partIndex += 1) {
      const size = partPayloadSize(message, message.content[partIndex]);
      if (size > 0 && (!best || size > best.size)) {
        best = { messageIndex: index, partIndex, size };
      }
    }
  }
  return best;
}

function truncateAt(working: MessageLike[], target: TruncationTarget): void {
  const message = working[target.messageIndex];
  if (!message) return;
  if (target.partIndex === null) {
    working[target.messageIndex] = { ...message, content: TRUNCATED_PLACEHOLDER };
    return;
  }
  if (!Array.isArray(message.content)) return;
  const parts = message.content.slice();
  parts[target.partIndex] = truncatePart(message, parts[target.partIndex]);
  working[target.messageIndex] = { ...message, content: parts };
}

export function pruneRequestContext(
  request: EstimateRequest,
  options: PruneContextOptions,
): PruneContextResult {
  const sourceMessages: MessageLike[] = Array.isArray(request?.messages) ? request.messages : [];
  const budgetTokens = options?.budgetTokens ?? 0;
  const beforeTokens = estimateRequestTokens({
    system: request?.system,
    messages: sourceMessages,
    tools: request?.tools,
    attachments: request?.attachments,
  });

  const noOp = {
    pruned: false,
    messages: sourceMessages as PruneContextResult["messages"],
    beforeTokens,
    afterTokens: beforeTokens,
    truncatedParts: 0,
  };

  if (budgetTokens <= 0 || beforeTokens <= budgetTokens || sourceMessages.length === 0) {
    return noOp;
  }

  const keepRecent = Math.max(0, Math.floor(options?.keepRecentMessages ?? DEFAULT_KEEP_RECENT));
  const truncatableEnd = sourceMessages.length - keepRecent;
  if (truncatableEnd <= 0) return noOp;

  // Copy the array so the original message objects (and system/tools) are never mutated.
  const working = sourceMessages.slice();
  let afterTokens = beforeTokens;
  let truncatedParts = 0;

  while (afterTokens > budgetTokens) {
    const target = findLargestTruncatable(working, truncatableEnd);
    if (!target) break;
    truncateAt(working, target);
    truncatedParts += 1;
    afterTokens = estimateRequestTokens({
      system: request?.system,
      messages: working,
      tools: request?.tools,
      attachments: request?.attachments,
    });
  }

  if (truncatedParts === 0) return noOp;
  return {
    pruned: true,
    messages: working as PruneContextResult["messages"],
    beforeTokens,
    afterTokens,
    truncatedParts,
  };
}
