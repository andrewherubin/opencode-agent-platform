import http from "node:http";

/**
 * Probe `127.0.0.1:<port>/api/health` to determine whether a Quarterdeck daemon
 * already owns the port. Returns true only when the responder is a healthy
 * Quarterdeck daemon (health payload with `status: "ok"` and a `version`).
 *
 * This is used to distinguish "already running" from a real port conflict when a
 * second daemon process fails to bind with EADDRINUSE (a common crash when the
 * plugin, CLI, and desktop shell race to auto-start the daemon).
 */
export function isQuarterdeckDaemon(port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      `http://127.0.0.1:${port}/api/health`,
      { timeout: timeoutMs },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk as string));
        res.on("end", () => {
          if (res.statusCode !== 200) {
            resolve(false);
            return;
          }
          try {
            const parsed = JSON.parse(data) as { status?: unknown; version?: unknown };
            resolve(parsed?.status === "ok" && typeof parsed?.version === "string");
          } catch {
            resolve(false);
          }
        });
      },
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

export type ListenErrorOutcome = "already_running" | "port_conflict" | "rethrow";

/**
 * Classify a server `error` event.
 *
 * - `EADDRINUSE` and the port is owned by a healthy Quarterdeck daemon →
 *   `"already_running"` (caller should exit cleanly).
 * - `EADDRINUSE` and the port is owned by something else → `"port_conflict"`
 *   (caller should fail loudly with guidance).
 * - Everything else (including undefined) → `"rethrow"` (caller rethrows/logs).
 */
export async function classifyListenError(
  error: { code?: string } | null | undefined,
  port: number,
  probe: (port: number) => Promise<boolean> = isQuarterdeckDaemon,
): Promise<ListenErrorOutcome> {
  if (!error || error.code !== "EADDRINUSE") return "rethrow";
  const ours = await probe(port);
  return ours ? "already_running" : "port_conflict";
}
