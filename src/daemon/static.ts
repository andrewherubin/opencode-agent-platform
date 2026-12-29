import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function contentType(filePath: string): string {
  return MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function candidateRoots(): string[] {
  const roots: string[] = [];
  // When bundled to dist/daemon.js, ui/dist is ../ui/dist relative to that file.
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    roots.push(path.resolve(here, "../ui/dist"));
    roots.push(path.resolve(here, "../../ui/dist"));
  } catch {
    // ignore
  }
  roots.push(path.resolve(process.cwd(), "ui/dist"));
  // Deduplicate while preserving order.
  return [...new Set(roots)];
}

async function resolveFile(root: string, urlPath: string): Promise<string | null> {
  // Normalize and prevent path traversal.
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, "");
  const safe = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, "");
  const target = path.resolve(root, safe);
  if (!target.startsWith(root)) return null;

  try {
    const st = await stat(target);
    if (st.isFile()) return target;
    if (st.isDirectory()) {
      const index = path.join(target, "index.html");
      const ist = await stat(index);
      if (ist.isFile()) return index;
    }
  } catch {
    // not found
  }
  return null;
}

async function findUiRoot(): Promise<string | null> {
  for (const root of candidateRoots()) {
    try {
      const st = await stat(path.join(root, "index.html"));
      if (st.isFile()) return root;
    } catch {
      // continue
    }
  }
  return null;
}

async function sendFile(req: IncomingMessage, res: ServerResponse, filePath: string): Promise<void> {
  const st = await stat(filePath);
  const headers: Record<string, string | number> = {
    "content-type": contentType(filePath),
    "content-length": st.size,
    "cache-control": path.basename(filePath) === "index.html" ? "no-cache" : "public, max-age=3600",
  };
  res.writeHead(200, headers);
  if ((req.method ?? "GET").toUpperCase() === "HEAD") {
    res.end();
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    res.on("finish", resolve);
    res.on("close", resolve);
    stream.pipe(res);
  });
}

/**
 * Serve built UI files from ui/dist. Returns true if the request was handled.
 * Falls back to index.html for non-API SPA routes when ui/dist exists.
 */
export async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    // Let API router handle method errors for /api; for other paths only GET/HEAD make sense.
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    if (!url.pathname.startsWith("/api/")) {
      // For non-GET static-ish requests, don't serve; but avoid confusing fallthrough.
      // Only claim if it's a path we'd otherwise serve.
    }
    // Do not claim non-GET; let existing handler decide (it returns 404/method errors).
    return false;
  }

  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
  const pathname = url.pathname;
  if (pathname.startsWith("/api/")) return false;

  const root = await findUiRoot();
  if (!root) return false;

  // Direct file hit (including /index.html and assets).
  const file = await resolveFile(root, pathname === "/" ? "/index.html" : pathname);
  if (file) {
    await sendFile(req, res, file);
    return true;
  }

  // SPA fallback: for extension-less routes, serve index.html.
  const hasExt = path.posix.basename(pathname).includes(".");
  if (!hasExt) {
    const index = path.join(root, "index.html");
    try {
      const st = await stat(index);
      if (st.isFile()) {
        await sendFile(req, res, index);
        return true;
      }
    } catch {
      // fall through
    }
  }

  return false;
}
