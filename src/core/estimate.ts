import type { Candidate } from "./types.js";

export interface EstimateRequest {
  system?: string | Array<{ text?: string; type?: string; [key: string]: unknown }>;
  messages?: Array<{ role?: string; content?: unknown }>;
  tools?: Record<string, { description?: string; input?: unknown; inputSchema?: unknown }>;
  attachments?: Array<{ kind?: string }>;
}

function systemToText(system: EstimateRequest["system"]): string {
  if (system == null) return "";
  if (typeof system === "string") return system;
  if (Array.isArray(system)) {
    return system
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          if (typeof part.text === "string") return part.text;
          try {
            return JSON.stringify(part);
          } catch {
            return String(part);
          }
        }
        return String(part);
      })
      .join("\n");
  }
  try {
    return JSON.stringify(system);
  } catch {
    return String(system);
  }
}

function stringifyContent(content: unknown): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (typeof content === "number" || typeof content === "boolean") return String(content);
  if (Array.isArray(content)) return content.map(stringifyContent).join("\n");
  if (typeof content === "object") {
    const obj = content as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (typeof obj.content === "string") return obj.content;
    try {
      return JSON.stringify(obj);
    } catch {
      return String(obj);
    }
  }
  return String(content);
}

function messagesToText(messages: EstimateRequest["messages"]): { text: string; count: number } {
  let text = "";
  let count = 0;
  for (const message of messages ?? []) {
    count += 1;
    if (message?.role) text += `${message.role}: `;
    text += stringifyContent(message?.content);
    text += "\n";
  }
  return { text, count };
}

function toolsToText(tools: EstimateRequest["tools"]): string {
  if (!tools) return "";
  return Object.entries(tools)
    .map(([name, tool]) => {
      const description = tool?.description ?? "";
      const schema = tool?.inputSchema ?? tool?.input;
      let schemaText = "";
      if (schema != null) {
        try {
          schemaText = JSON.stringify(schema);
        } catch {
          schemaText = String(schema);
        }
      }
      return `${name}: ${description}\n${schemaText}`;
    })
    .join("\n");
}

function attachmentTokens(attachments: EstimateRequest["attachments"]): number {
  let total = 0;
  for (const attachment of attachments ?? []) {
    const kind = String(attachment?.kind ?? "").toLowerCase();
    if (kind === "image") total += 1000;
    else if (kind === "pdf") total += 2000;
    else if (kind === "audio" || kind === "video") total += 1000;
    else total += 500;
  }
  return total;
}

export function estimateRequestTokens(request: EstimateRequest): number {
  const systemText = systemToText(request?.system);
  const { text: messagesText, count: messageCount } = messagesToText(request?.messages);
  const toolsText = toolsToText(request?.tools);
  const allText = [systemText, messagesText, toolsText].filter(Boolean).join("\n");
  const charTokens = allText.length / 3.6;
  const overhead = messageCount * 8 + 64;
  const tokens = charTokens + overhead + attachmentTokens(request?.attachments);
  return Math.ceil(tokens);
}

export function fitsContext(candidate: Candidate, estimatedInput: number, outputReserve?: number): boolean {
  const reserve = outputReserve ?? (candidate.local ? 1024 : 4096);
  const factor = candidate.local ? 0.9 : 0.95;
  const estimated = candidate.local
    ? Math.max(estimatedInput, Math.ceil(estimatedInput * 1.4) + 1200)
    : estimatedInput;
  const required = estimated + reserve;
  return required <= candidate.context * factor;
}
