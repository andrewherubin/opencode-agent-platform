import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { pollUsageLimits } from "../../../src/plugin/usage-limits.js";
import type { DaemonClient } from "../../../src/plugin/daemon-client.js";

describe("pollUsageLimits", () => {
  let mockDaemon: Partial<DaemonClient>;
  let mockCtx: unknown;

  beforeEach(() => {
    mockDaemon = {
      post: vi.fn(),
    };
    mockCtx = {};
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 0 when context is empty", async () => {
    const result = await pollUsageLimits(mockDaemon as any, {});
    expect(result).toBe(0);
    expect(mockDaemon.post).not.toHaveBeenCalled();
  });

  it("returns 0 when context is null", async () => {
    const result = await pollUsageLimits(mockDaemon as any, null);
    expect(result).toBe(0);
    expect(mockDaemon.post).not.toHaveBeenCalled();
  });

  it("returns 0 when context is undefined", async () => {
    const result = await pollUsageLimits(mockDaemon as any, undefined);
    expect(result).toBe(0);
    expect(mockDaemon.post).not.toHaveBeenCalled();
  });

  it("reads limits from experimental.usage.limits", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            {
              providerID: "openai",
              window: "day",
              percent: 50,
              resetsAt: Date.now() + 3600000,
            },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(1);
    expect(mockDaemon.post).toHaveBeenCalledWith("/api/limits", expect.any(Object));
    expect(mockDaemon.post).toHaveBeenCalledWith("/api/limits/evaluate", {});
  });

  it("reads limits from usage.limits", async () => {
    mockCtx = {
      usage: {
        limits: [
          {
            provider: "anthropic",
            period: "week",
            usagePercent: 75,
            resetAt: Date.now() + 86400000,
          },
        ],
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(1);
  });

  it("reads limits from experimental.limits", async () => {
    mockCtx = {
      experimental: {
        limits: [
          {
            source: "custom",
            name: "monthly",
            ratio: 0.25,
            reset_time: Date.now() + 2592000000,
          },
        ],
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(1);
  });

  it("handles function-based limits", async () => {
    const limitData = [
      { providerID: "test", percent: 30, resetsAt: Date.now() },
    ];

    mockCtx = {
      experimental: {
        usage: {
          limits: () => limitData,
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(1);
  });

  it("handles function that throws", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: () => {
            throw new Error("Failed");
          },
        },
      },
    };

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(0);
    expect(mockDaemon.post).not.toHaveBeenCalled();
  });

  it("normalizes 0-100 percentage to 0-1", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "test", percent: 75, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(mockDaemon.post).toHaveBeenCalledWith(
      "/api/limits",
      expect.objectContaining({
        percent: 0.75,
      }),
    );
  });

  it("keeps 0-1 percentage as-is", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "test", percent: 0.5, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(mockDaemon.post).toHaveBeenCalledWith(
      "/api/limits",
      expect.objectContaining({
        percent: 0.5,
      }),
    );
  });

  it("converts seconds timestamp to milliseconds", async () => {
    const secondsTimestamp = 1704067200; // 2024-01-01 00:00:00 UTC in seconds
    const expectedMs = secondsTimestamp * 1000;

    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "test", percent: 50, resets_at: secondsTimestamp },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    const reported = vi.mocked(mockDaemon.post!).mock.calls[0][1] as any;
    expect(reported.resetsAt).toBe(expectedMs);
  });

  it("keeps millisecond timestamp as-is", async () => {
    const msTimestamp = Date.now();

    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "test", percent: 50, resetsAt: msTimestamp },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    const reported = vi.mocked(mockDaemon.post!).mock.calls[0][1] as any;
    expect(reported.resetsAt).toBe(msTimestamp);
  });

  it("uses default resetsAt when not provided", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "test", percent: 50 },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    const reported = vi.mocked(mockDaemon.post!).mock.calls[0][1] as any;
    expect(reported.resetsAt).toBeGreaterThan(Date.now());
  });

  it("handles items array shape", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: {
            items: [
              { providerID: "test", percent: 30, resetsAt: Date.now() },
            ],
          },
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(1);
  });

  it("handles limits array shape", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: {
            limits: [
              { providerID: "test", percent: 30, resetsAt: Date.now() },
            ],
          },
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(1);
  });

  it("handles data array shape", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: {
            data: [
              { providerID: "test", percent: 30, resetsAt: Date.now() },
            ],
          },
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(1);
  });

  it("handles object of windows", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: {
            daily: { providerID: "test", percent: 30, resetsAt: Date.now() },
            weekly: { providerID: "test", percent: 60, resetsAt: Date.now() },
          },
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(2);
  });

  it("detects limited flag from percent >= 1", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "test", percent: 100, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    const reported = vi.mocked(mockDaemon.post!).mock.calls[0][1] as any;
    expect(reported.limited).toBe(true);
  });

  it("uses explicit limited flag when provided", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "test", percent: 50, limited: false, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    const reported = vi.mocked(mockDaemon.post!).mock.calls[0][1] as any;
    expect(reported.limited).toBe(false);
  });

  it("handles daemon post failure gracefully", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "test", percent: 50, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockRejectedValue(new Error("Network error"));

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(0);
  });

  it("handles malformed limit item", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { invalid: "no percent field" },
            { providerID: "valid", percent: 50, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    // Should only report the valid item
    expect(result).toBe(1);
  });

  it("skips limit item without percent", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "test", resetsAt: Date.now() },
          ],
        },
      },
    };

    const result = await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(result).toBe(0);
    expect(mockDaemon.post).not.toHaveBeenCalled();
  });

  it("uses source field when provided", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { source: "custom-source", percent: 50, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    const reported = vi.mocked(mockDaemon.post!).mock.calls[0][1] as any;
    expect(reported.source).toBe("custom-source");
  });

  it("uses providerID from providerID field", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { providerID: "openai", percent: 50, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    const reported = vi.mocked(mockDaemon.post!).mock.calls[0][1] as any;
    expect(reported.providerID).toBe("openai");
  });

  it("uses providerID from provider field", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { provider: "anthropic", percent: 50, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    const reported = vi.mocked(mockDaemon.post!).mock.calls[0][1] as any;
    expect(reported.providerID).toBe("anthropic");
  });

  it("uses default source when none provided", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { percent: 50, resetsAt: Date.now() },
          ],
        },
      },
    };

    vi.mocked(mockDaemon.post!).mockResolvedValue({ ok: true });

    await pollUsageLimits(mockDaemon as any, mockCtx);

    const reported = vi.mocked(mockDaemon.post!).mock.calls[0][1] as any;
    expect(reported.source).toBe("opencode");
  });

  it("does not evaluate when no limits reported", async () => {
    mockCtx = {
      experimental: {
        usage: {
          limits: [
            { invalid: "no percent" },
          ],
        },
      },
    };

    await pollUsageLimits(mockDaemon as any, mockCtx);

    expect(mockDaemon.post).not.toHaveBeenCalledWith("/api/limits/evaluate", {});
  });
});
