import http from "node:http";
import type { AddressInfo } from "node:net";

export interface MockMessage {
  role?: string;
  content?: unknown;
  tool_calls?: unknown;
}

export interface MockRequest {
  method: string;
  url: string;
  model: string;
  messages: MockMessage[];
  toolCount: number;
  /** Title-generation request (tools=0, "Reply with only the title"). */
  title: boolean;
  /** Request made by a subagent child session. */
  child: boolean;
  /** Text of the last message. */
  lastText: string;
  status: number;
}

export interface MockProviderOptions {
  /** Subagent tool-call payload returned for the prompt containing `DELEGATE_SUBAGENT`. */
  delegateAgent?: string;
  delegatePrompt?: string;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join(" ");
  }
  if (content === undefined || content === null) return "";
  return JSON.stringify(content);
}

function allText(messages: MockMessage[]): string {
  return messages.map((message) => contentText(message.content)).join("\n");
}

function sse(res: http.ServerResponse, model: string, text: string): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const base = { id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
  res.write(
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`,
  );
  res.write(
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } })}\n\n`,
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

function sseToolCall(
  res: http.ServerResponse,
  model: string,
  callId: string,
  args: Record<string, unknown>,
): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const base = { id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
  res.write(
    `data: ${JSON.stringify({
      ...base,
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              { index: 0, id: callId, type: "function", function: { name: "subagent", arguments: JSON.stringify(args) } },
            ],
          },
          finish_reason: null,
        },
      ],
    })}\n\n`,
  );
  res.write(
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`,
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

/**
 * In-process OpenAI-compatible mock used by the end-to-end tests. It streams SSE responses and
 * reacts to the prompt text so assertions can tell which model actually served each request.
 */
export class MockProvider {
  readonly requests: MockRequest[] = [];
  readonly rateLimited = new Set<string>();
  retryAfterSeconds = 120;
  delegate = false;
  private delegateCalls = 0;
  private server?: http.Server;
  private readonly options: MockProviderOptions;

  constructor(options: MockProviderOptions = {}) {
    this.options = options;
  }

  get port(): number {
    if (!this.server) throw new Error("mock provider not started");
    return (this.server.address() as AddressInfo).port;
  }

  get baseURL(): string {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  reset(): void {
    this.requests.length = 0;
    this.rateLimited.clear();
    this.retryAfterSeconds = 120;
    this.delegate = false;
    this.delegateCalls = 0;
  }

  /** Requests made by the main agent (not title generation, not the child session). */
  primaryRequests(): MockRequest[] {
    return this.requests.filter((request) => !request.title && !request.child);
  }

  childRequests(): MockRequest[] {
    return this.requests.filter((request) => request.child);
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += String(chunk);
      });
      req.on("end", () => this.handle(req, res, body));
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
  }

  async close(): Promise<void> {
    if (!this.server) return;
    const server = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse, body: string): void {
    let parsed: { model?: unknown; messages?: unknown; tools?: unknown } = {};
    try {
      parsed = JSON.parse(body) as typeof parsed;
    } catch {
      // fall through with empty body
    }
    const model = typeof parsed.model === "string" ? parsed.model : "";
    const messages = Array.isArray(parsed.messages) ? (parsed.messages as MockMessage[]) : [];
    const toolCount = Array.isArray(parsed.tools) ? parsed.tools.length : 0;
    const last = messages[messages.length - 1];
    const lastText = contentText(last?.content);
    const joined = allText(messages);
    const title = toolCount === 0 && /reply with only the title/i.test(lastText);
    const child = /you are a subagent spawned by another session/i.test(joined);
    const record: MockRequest = { method: req.method ?? "GET", url: req.url ?? "", model, messages, toolCount, title, child, lastText, status: 0 };
    this.requests.push(record);

    if (req.url?.endsWith("/models")) {
      record.status = 200;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: ["alpha", "beta", "gamma", "acme/omega"].map((id) => ({ id, object: "model" })) }));
      return;
    }

    if (title) {
      record.status = 200;
      sse(res, model, "Mock title");
      return;
    }

    if (this.rateLimited.has(model)) {
      record.status = 429;
      res.writeHead(429, { "content-type": "application/json", "retry-after": String(this.retryAfterSeconds) });
      res.end(
        JSON.stringify({
          error: { message: "Rate limit exceeded: free-models-per-min", type: "rate_limit_error", code: "rate_limit_exceeded" },
        }),
      );
      return;
    }

    record.status = 200;
    const isEmpty = messages.length === 0;
    const isDelegatePrompt =
      this.delegate &&
      toolCount > 0 &&
      last?.role === "user" &&
      lastText.includes("DELEGATE_SUBAGENT") &&
      !isEmpty;
    if (isDelegatePrompt) {
      this.delegateCalls += 1;
      // Only the first primary request for the delegate prompt emits the tool call; once the
      // tool result comes back the parent gets its normal text answer.
      if (this.delegateCalls === 1) {
        this.delegate = false;
        sseToolCall(res, model, "call_sub_1", {
          agent: this.options.delegateAgent ?? "explore",
          description: "map the repository",
          prompt: this.options.delegatePrompt ?? "Explore the repository structure and report what you find",
        });
        return;
      }
    }

    // A tool result is in the transcript once the subagent tool has run (the system prompt itself
    // mentions `<background-result`, so only message roles are reliable here).
    const isToolResult = messages.some((message) => message.role === "tool");
    const text = child ? `CHILD-OK-${model}` : isToolResult ? `PARENT-AFTER-${model}` : `OK-${model}`;
    sse(res, model, text);
  }
}
