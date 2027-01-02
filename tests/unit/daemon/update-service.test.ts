import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { checkForUpdate, compareVersions, type UpdateInfo } from "../../../src/daemon/update-service.js";

describe("compareVersions", () => {
  it("returns 0 for equal versions", () => {
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("2.5.3", "2.5.3")).toBe(0);
  });

  it("returns positive when first is greater", () => {
    expect(compareVersions("2.0.0", "1.0.0")).toBe(1);
    expect(compareVersions("1.1.0", "1.0.0")).toBe(1);
    expect(compareVersions("1.0.1", "1.0.0")).toBe(1);
    expect(compareVersions("10.0.0", "9.9.9")).toBe(1);
  });

  it("returns negative when first is less", () => {
    expect(compareVersions("1.0.0", "2.0.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.1.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.1")).toBe(-1);
  });

  it("handles versions with v prefix", () => {
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0", "v1.0.0")).toBe(0);
    expect(compareVersions("v2.0.0", "v1.0.0")).toBe(1);
  });

  it("handles versions with hyphen", () => {
    expect(compareVersions("1.0.0-beta", "1.0.0")).toBe(0);
    expect(compareVersions("1-0-0", "1.0.0")).toBe(0);
  });

  it("handles versions with plus sign", () => {
    expect(compareVersions("1.0.0+build1", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0", "1.0.0+build2")).toBe(0);
  });

  it("handles partial versions", () => {
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
    expect(compareVersions("1", "1.0.0")).toBe(0);
    expect(compareVersions("2", "1.9.9")).toBe(1);
  });

  it("handles invalid version parts as zero", () => {
    expect(compareVersions("1.a.0", "1.0.0")).toBe(0);
    expect(compareVersions("invalid", "0.0.0")).toBe(0);
    expect(compareVersions("", "")).toBe(0);
  });

  it("handles different length versions", () => {
    expect(compareVersions("1.0.0.1", "1.0.0")).toBe(0); // Only first 3 parts matter
    expect(compareVersions("2.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.0", "1.0.1")).toBe(-1);
  });

  it("handles major version differences", () => {
    expect(compareVersions("3.0.0", "2.0.0")).toBe(1);
    expect(compareVersions("1.0.0", "3.0.0")).toBe(-1);
  });
});

describe("checkForUpdate", () => {
  const originalFetch = global.fetch;
  const originalEnv = process.env.HELM_REPO;

  beforeEach(() => {
    global.fetch = vi.fn();
    delete process.env.HELM_REPO;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalEnv) {
      process.env.HELM_REPO = originalEnv;
    } else {
      delete process.env.HELM_REPO;
    }
  });

  it("returns update available when latest is greater", async () => {
    const mockData = {
      tag_name: "v2.0.0",
      html_url: "https://github.com/user/repo/releases/tag/v2.0.0",
      published_at: "2024-01-01T00:00:00Z",
      assets: [
        { name: "app.exe", size: 1000, browser_download_url: "https://example.com/app.exe" },
      ],
    };
    
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(mockData),
    });

    const result = await checkForUpdate("1.0.0");
    
    expect(result.updateAvailable).toBe(true);
    expect(result.latestVersion).toBe("2.0.0");
    expect(result.currentVersion).toBe("1.0.0");
    expect(result.url).toBe(mockData.html_url);
    expect(result.publishedAt).toBe(mockData.published_at);
  });

  it("returns no update when current is latest", async () => {
    const mockData = { tag_name: "v1.0.0" };
    
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(mockData),
    });

    const result = await checkForUpdate("1.0.0");
    
    expect(result.updateAvailable).toBe(false);
    expect(result.latestVersion).toBe("1.0.0");
  });

  it("returns no update when current is newer", async () => {
    const mockData = { tag_name: "v1.0.0" };
    
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(mockData),
    });

    const result = await checkForUpdate("2.0.0");
    
    expect(result.updateAvailable).toBe(false);
  });

  it("filters out blockmap files from assets", async () => {
    const mockData = {
      tag_name: "v2.0.0",
      assets: [
        { name: "app.exe", size: 1000, browser_download_url: "https://example.com/app.exe" },
        { name: "app.exe.blockmap", size: 100, browser_download_url: "https://example.com/blockmap" },
      ],
    };
    
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(mockData),
    });

    const result = await checkForUpdate("1.0.0");
    
    expect(result.assets).toHaveLength(1);
    expect(result.assets?.[0]?.name).toBe("app.exe");
  });

  it("handles HTTP errors", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
    });

    const result = await checkForUpdate("1.0.0");
    
    expect(result.error).toBe("github_http_404");
    expect(result.updateAvailable).toBeUndefined();
  });

  it("handles network errors", async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error("network error"));

    const result = await checkForUpdate("1.0.0");
    
    expect(result.error).toBe("network error");
  });

  it("handles timeout", async () => {
    global.fetch = vi.fn().mockImplementation(() => {
      return new Promise((_, reject) => {
        setTimeout(() => reject(new Error("timeout")), 100);
      });
    });

    const result = await checkForUpdate("1.0.0");
    
    expect(result.error).toBeDefined();
  });

  it("uses custom repo from env", async () => {
    process.env.HELM_REPO = "custom/repo";
    const mockData = { tag_name: "v2.0.0" };
    
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(mockData),
    });

    await checkForUpdate("1.0.0");
    
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.github.com/repos/custom/repo/releases/latest",
      expect.any(Object),
    );
  });

  it("uses default repo", async () => {
    const mockData = { tag_name: "v2.0.0" };
    
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(mockData),
    });

    await checkForUpdate("1.0.0");
    
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.github.com/repos/andrewherubin/quarterdeck/releases/latest",
      expect.any(Object),
    );
  });

  it("handles missing tag_name", async () => {
    const mockData = { html_url: "https://example.com" };
    
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(mockData),
    });

    const result = await checkForUpdate("1.0.0");
    
    expect(result.latestVersion).toBeUndefined();
    expect(result.updateAvailable).toBe(false);
  });

  it("handles non-exe assets", async () => {
    const mockData = {
      tag_name: "v2.0.0",
      assets: [
        { name: "app.dmg", size: 1000, browser_download_url: "https://example.com/app.dmg" },
        { name: "app.zip", size: 500, browser_download_url: "https://example.com/app.zip" },
      ],
    };
    
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(mockData),
    });

    const result = await checkForUpdate("1.0.0");
    
    expect(result.assets).toHaveLength(0);
  });

  it("returns UpdateInfo with all fields", async () => {
    const mockData = {
      tag_name: "v2.0.0",
      html_url: "https://example.com",
      published_at: "2024-01-01",
      assets: [{ name: "app.exe", size: 100, browser_download_url: "https://example.com/app.exe" }],
    };
    
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(mockData),
    });

    const result: UpdateInfo = await checkForUpdate("1.0.0");
    
    expect(result).toHaveProperty("currentVersion");
    expect(result).toHaveProperty("latestVersion");
    expect(result).toHaveProperty("updateAvailable");
    expect(result).toHaveProperty("url");
    expect(result).toHaveProperty("publishedAt");
    expect(result).toHaveProperty("assets");
  });
});
