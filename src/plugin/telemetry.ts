/** Small helper to POST decisions/calls to the daemon with retry/backoff. */

export interface PostOptions {
  url: string;
  body: unknown;
  retries?: number;
  baseDelayMs?: number;
  fetchImpl?: typeof fetch;
}

export async function postWithRetry(options: PostOptions): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const retries = Math.max(0, options.retries ?? 3);
  const baseDelay = Math.max(10, options.baseDelayMs ?? 100);
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(options.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(options.body),
      });
      if (response.ok) return true;
    } catch {
      // fall through to retry
    }
    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, baseDelay * 2 ** attempt));
    }
  }
  return false;
}

export class TelemetryClient {
  constructor(private readonly baseURL: string, private readonly fetchImpl: typeof fetch = fetch) {}

  async reportDecision(decision: unknown): Promise<boolean> {
    return postWithRetry({ url: `${this.baseURL}/api/decisions`, body: decision, fetchImpl: this.fetchImpl });
  }

  async reportCall(call: unknown): Promise<boolean> {
    return postWithRetry({ url: `${this.baseURL}/api/calls`, body: call, fetchImpl: this.fetchImpl });
  }
}