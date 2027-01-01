import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { sendDesktopNotification, sendWebhook } from "../../../src/daemon/notifications.js";
import { spawn } from "node:child_process";

vi.mock("node:child_process");

describe("sendDesktopNotification", () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  it("returns immediately on non-Windows platforms", async () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    
    const notification = {
      title: "Test",
      message: "Test message",
    };

    await sendDesktopNotification(notification);
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();
  });

  it("returns immediately on macOS", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    
    const notification = {
      title: "Test",
      message: "Test message",
    };

    await sendDesktopNotification(notification);
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();
  });

  it("spawns PowerShell on Windows", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    
    const mockChild = {
      on: vi.fn((event, callback) => {
        if (event === "close") callback();
        return mockChild;
      }),
    };
    vi.mocked(spawn).mockReturnValue(mockChild as any);

    const notification = {
      title: "Test Title",
      message: "Test Message",
    };

    await sendDesktopNotification(notification);
    
    expect(spawn).toHaveBeenCalledWith(
      "powershell.exe",
      expect.arrayContaining([
        expect.stringContaining("Test Title"),
      ]),
      expect.objectContaining({
        stdio: "ignore",
        windowsHide: true,
      }),
    );
  });

  it("handles PowerShell close event", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    
    let closeCallback: (() => void) | undefined;
    const mockChild = {
      on: vi.fn((event, callback) => {
        if (event === "close") closeCallback = callback;
        return mockChild;
      }),
    };
    vi.mocked(spawn).mockReturnValue(mockChild as any);

    const notification = {
      title: "Test",
      message: "Test",
    };

    const promise = sendDesktopNotification(notification);
    
    // Simulate close event
    closeCallback!();
    
    await expect(promise).resolves.toBeUndefined();
  });

  it("handles PowerShell error event gracefully", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    
    let errorCallback: (() => void) | undefined;
    const mockChild = {
      on: vi.fn((event, callback) => {
        if (event === "error") errorCallback = callback;
        return mockChild;
      }),
    };
    vi.mocked(spawn).mockReturnValue(mockChild as any);

    const notification = {
      title: "Test",
      message: "Test",
    };

    const promise = sendDesktopNotification(notification);
    
    // Simulate error event
    errorCallback!();
    
    await expect(promise).resolves.toBeUndefined();
  });

  it("includes optional URL in notification", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    
    const mockChild = {
      on: vi.fn((event, callback) => {
        if (event === "close") callback();
        return mockChild;
      }),
    };
    vi.mocked(spawn).mockReturnValue(mockChild as any);

    const notification = {
      title: "Test",
      message: "Test",
      url: "https://example.com",
    };

    await sendDesktopNotification(notification);
    expect(spawn).toHaveBeenCalled();
  });
});

describe("sendWebhook", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("sends POST request with JSON payload", async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response(null, { status: 200 }));

    const url = "https://hooks.example.com/webhook";
    const payload = { event: "test", data: { key: "value" } };

    await sendWebhook(url, payload);

    expect(global.fetch).toHaveBeenCalledWith(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  });

  it("handles webhook failure gracefully", async () => {
    vi.mocked(global.fetch).mockRejectedValue(new Error("Network error"));

    const url = "https://hooks.example.com/webhook";
    const payload = { event: "test" };

    // Should not throw
    await expect(sendWebhook(url, payload)).resolves.toBeUndefined();
  });

  it("handles HTTP error responses gracefully", async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response(null, { status: 500 }));

    const url = "https://hooks.example.com/webhook";
    const payload = { event: "test" };

    // Should not throw
    await expect(sendWebhook(url, payload)).resolves.toBeUndefined();
  });

  it("sends empty object payload", async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response(null, { status: 200 }));

    await sendWebhook("https://example.com", {});

    expect(global.fetch).toHaveBeenCalledWith(
      "https://example.com",
      expect.objectContaining({
        body: "{}",
      }),
    );
  });
});
