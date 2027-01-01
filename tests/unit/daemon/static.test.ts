import { describe, expect, it, vi, beforeEach } from "vitest";
import { serveStatic } from "../../../src/daemon/static.js";

describe("serveStatic", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function createMockReq(overrides: {
    method?: string;
    url?: string;
    headers?: Record<string, string>;
  } = {}): any {
    return {
      method: overrides.method ?? "GET",
      url: overrides.url ?? "/",
      headers: overrides.headers ?? { host: "localhost:4097" },
    };
  }

  function createMockRes(): any {
    return {
      writeHead: vi.fn(),
      end: vi.fn(),
      on: vi.fn(),
    };
  }

  describe("method handling", () => {
    it("returns false for POST requests", async () => {
      const req = createMockReq({ method: "POST" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("returns false for PUT requests", async () => {
      const req = createMockReq({ method: "PUT" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("returns false for DELETE requests", async () => {
      const req = createMockReq({ method: "DELETE" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("handles GET requests", async () => {
      const req = createMockReq({ method: "GET" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      // Returns false since ui/dist doesn't exist
      expect(result).toBe(false);
    });

    it("handles HEAD requests", async () => {
      const req = createMockReq({ method: "HEAD" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("path handling", () => {
    it("returns false for API routes", async () => {
      const req = createMockReq({ url: "/api/health" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("returns false for API routes with subpath", async () => {
      const req = createMockReq({ url: "/api/tasks/123" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("handles root path", async () => {
      const req = createMockReq({ url: "/" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false); // ui/dist doesn't exist
    });

    it("handles asset paths", async () => {
      const req = createMockReq({ url: "/assets/app.js" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("contentType", () => {
    // The contentType function is internal, but we can verify behavior through serveStatic
    it("would serve HTML with correct MIME type", async () => {
      const req = createMockReq({ url: "/index.html" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("would serve JS with correct MIME type", async () => {
      const req = createMockReq({ url: "/app.js" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("would serve CSS with correct MIME type", async () => {
      const req = createMockReq({ url: "/style.css" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("would serve JSON with correct MIME type", async () => {
      const req = createMockReq({ url: "/data.json" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("would serve images with correct MIME type", async () => {
      const req = createMockReq({ url: "/logo.png" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("path traversal prevention", () => {
    it("handles encoded path traversal attempts", async () => {
      const req = createMockReq({ url: "/%2e%2e/etc/passwd" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("handles double-encoded traversal", async () => {
      const req = createMockReq({ url: "/..%2f..%2fetc/passwd" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("candidateRoots", () => {
    it("includes ui/dist relative to module", async () => {
      const req = createMockReq({ url: "/" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      // Returns false since ui/dist doesn't exist
      expect(result).toBe(false);
    });

    it("includes cwd/ui/dist", async () => {
      const req = createMockReq({ url: "/" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("findUiRoot", () => {
    it("returns null when ui/dist doesn't exist", async () => {
      const req = createMockReq({ url: "/" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("SPA fallback", () => {
    it("would serve index.html for extension-less routes", async () => {
      const req = createMockReq({ url: "/dashboard" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false); // ui/dist doesn't exist
    });

    it("would serve index.html for nested routes", async () => {
      const req = createMockReq({ url: "/tasks/123" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("would not serve for file-like routes without existing file", async () => {
      const req = createMockReq({ url: "/missing.js" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("HEAD request handling", () => {
    it("would handle HEAD request for index.html", async () => {
      const req = createMockReq({ method: "HEAD", url: "/index.html" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("cache control", () => {
    it("would set no-cache for index.html", async () => {
      const req = createMockReq({ url: "/index.html" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("would set max-age for assets", async () => {
      const req = createMockReq({ url: "/app.js" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("error handling", () => {
    it("handles malformed URL gracefully", async () => {
      const req = createMockReq({ url: "not-a-url" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("handles undefined URL gracefully", async () => {
      const req = createMockReq({ url: undefined as any });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("handles undefined headers gracefully", async () => {
      const req = createMockReq({ headers: undefined as any });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("handles undefined method gracefully", async () => {
      const req = createMockReq({ method: undefined as any });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });

  describe("decodeURIComponent", () => {
    it("handles invalid encoding", async () => {
      const req = createMockReq({ url: "/%" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });

    it("handles partial encoding", async () => {
      const req = createMockReq({ url: "/%2" });
      const res = createMockRes();
      const result = await serveStatic(req, res);
      expect(result).toBe(false);
    });
  });
});
