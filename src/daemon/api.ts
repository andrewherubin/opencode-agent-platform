import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type {
  ApiError,
  CallReport,
  DecisionReport,
  HealthResponse,
  IssueReportRequest,
  LeaseAcquireRequest,
  LeaseReleaseRequest,
  LeaseRenewRequest,
} from "../shared/protocol.js";
import { insertCall, insertDecision } from "./usage-service.js";
import {
  acquireLease,
  clearCooldown,
  clearIssue,
  listCooldowns,
  listIssues,
  releaseLease,
  renewLease,
  reportIssue,
  resolveIssue,
} from "./router-service.js";

export interface ApiContext {
  startedAt: number;
  home: string;
  version: string;
}

const MAX_BODY_BYTES = 1024 * 1024;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, code: string, message: string, details?: unknown): void {
  const body: ApiError = { code, message };
  if (details !== undefined) body.details = details;
  sendJson(res, status, body);
}

function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const body = await readBody(req);
  if (body.length === 0) return {} as T;
  try {
    return JSON.parse(body.toString("utf8")) as T;
  } catch {
    throw new Error("invalid_json");
  }
}

function getUrl(req: IncomingMessage): URL {
  const host = req.headers.host ?? "127.0.0.1";
  return new URL(req.url ?? "/", `http://${host}`);
}

function methodNotAllowed(res: ServerResponse): void {
  sendError(res, 405, "method_not_allowed", "Method not allowed");
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function requireString(value: unknown, name: string): string {
  if (typeof value === "string" && value.trim() !== "") return value;
  throw new Error(`missing_or_invalid_${name}`);
}

function requireNumber(value: unknown, name: string): number {
  const n = asNumber(value);
  if (n === undefined) throw new Error(`missing_or_invalid_${name}`);
  return n;
}

export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  db: DatabaseSync,
  ctx?: ApiContext,
): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  const url = getUrl(req);
  const pathname = url.pathname;

  try {
    if (method === "GET" && pathname === "/api/health") {
      const body: HealthResponse = {
        status: "ok",
        version: ctx?.version ?? "0.1.0",
        pid: process.pid,
        startedAt: ctx?.startedAt ?? Date.now(),
        home: ctx?.home ?? "",
      };
      sendJson(res, 200, body);
      return;
    }

    if (pathname === "/api/cooldowns" && method === "GET") {
      const now = asNumber(url.searchParams.get("now") ?? undefined);
      const rows = listCooldowns(db, now);
      sendJson(res, 200, { items: rows, now: now ?? Date.now() });
      return;
    }

    if (pathname === "/api/cooldowns/clear" && method === "POST") {
      const body = await readJsonBody<{ key?: unknown }>(req);
      const key = requireString(body.key, "key");
      const cleared = clearCooldown(db, key);
      sendJson(res, 200, { cleared, key });
      return;
    }

    if (pathname === "/api/issues" && method === "GET") {
      const status = asString(url.searchParams.get("status") ?? undefined);
      const items = listIssues(db, status);
      sendJson(res, 200, { items });
      return;
    }

    if (pathname === "/api/issues/report" && method === "POST") {
      const body = await readJsonBody<Partial<IssueReportRequest>>(req);
      const report: IssueReportRequest = {
        key: requireString(body.key, "key"),
        kind: requireString(body.kind, "kind"),
        scope: requireString(body.scope, "scope"),
        providerID: asString(body.providerID),
        modelID: asString(body.modelID),
        taskClass: asString(body.taskClass),
        reason: requireString(body.reason, "reason"),
        until: requireNumber(body.until, "until"),
      };
      const item = reportIssue(db, report);
      sendJson(res, 200, { item });
      return;
    }

    if (pathname === "/api/issues/clear" && method === "POST") {
      const body = await readJsonBody<{ key?: unknown }>(req);
      const key = requireString(body.key, "key");
      const cleared = clearIssue(db, key);
      sendJson(res, 200, { cleared, key });
      return;
    }

    if (pathname === "/api/issues/resolve" && method === "POST") {
      const body = await readJsonBody<{ key?: unknown }>(req);
      const key = requireString(body.key, "key");
      const item = resolveIssue(db, key);
      if (!item) {
        sendError(res, 404, "not_found", "Issue not found");
        return;
      }
      sendJson(res, 200, { item });
      return;
    }

    if (pathname === "/api/local/lease" && method === "POST") {
      const body = await readJsonBody<Partial<LeaseAcquireRequest>>(req);
      const leaseReq: LeaseAcquireRequest = {
        slot: requireString(body.slot, "slot"),
        sessionID: requireString(body.sessionID, "sessionID"),
        requestID: requireString(body.requestID, "requestID"),
        agent: asString(body.agent),
        ttlMs: asNumber(body.ttlMs),
      };
      const result = acquireLease(db, leaseReq);
      sendJson(res, result.granted ? 200 : 409, result);
      return;
    }

    if (pathname === "/api/local/lease/renew" && method === "POST") {
      const body = await readJsonBody<Partial<LeaseRenewRequest>>(req);
      const leaseReq: LeaseRenewRequest = {
        slot: requireString(body.slot, "slot"),
        requestID: requireString(body.requestID, "requestID"),
        ttlMs: asNumber(body.ttlMs),
      };
      const result = renewLease(db, leaseReq);
      sendJson(res, result.granted ? 200 : 409, result);
      return;
    }

    if (pathname === "/api/local/lease/release" && method === "POST") {
      const body = await readJsonBody<Partial<LeaseReleaseRequest>>(req);
      const leaseReq: LeaseReleaseRequest = {
        slot: requireString(body.slot, "slot"),
        requestID: requireString(body.requestID, "requestID"),
      };
      const result = releaseLease(db, leaseReq);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/decisions" && method === "POST") {
      const body = await readJsonBody<Partial<DecisionReport>>(req);
      const decision: DecisionReport = {
        id: requireString(body.id, "id"),
        sessionID: asString(body.sessionID),
        taskID: asString(body.taskID),
        requestKind: requireString(body.requestKind, "requestKind"),
        origin: requireString(body.origin, "origin"),
        chosenProvider: requireString(body.chosenProvider, "chosenProvider"),
        chosenModel: requireString(body.chosenModel, "chosenModel"),
        chosenTier: requireString(body.chosenTier, "chosenTier") as DecisionReport["chosenTier"],
        reason: requireString(body.reason, "reason"),
        estimatedInputTokens: requireNumber(body.estimatedInputTokens, "estimatedInputTokens"),
        outputReserve: requireNumber(body.outputReserve, "outputReserve"),
        contextWindow: requireNumber(body.contextWindow, "contextWindow"),
        utilization: requireNumber(body.utilization, "utilization"),
        rejected: Array.isArray(body.rejected) ? (body.rejected as DecisionReport["rejected"]) : [],
        localLease: asString(body.localLease),
        createdAt: requireNumber(body.createdAt, "createdAt"),
      };
      insertDecision(db, decision);
      sendJson(res, 200, { ok: true, id: decision.id });
      return;
    }

    if (pathname === "/api/calls" && method === "POST") {
      const body = await readJsonBody<Partial<CallReport>>(req);
      const call: CallReport = {
        id: requireString(body.id, "id"),
        decisionID: asString(body.decisionID),
        sessionID: asString(body.sessionID),
        taskID: asString(body.taskID),
        agent: asString(body.agent),
        requestKind: requireString(body.requestKind, "requestKind"),
        origin: requireString(body.origin, "origin"),
        providerID: requireString(body.providerID, "providerID"),
        modelID: requireString(body.modelID, "modelID"),
        tier: requireString(body.tier, "tier") as CallReport["tier"],
        inputTokens: requireNumber(body.inputTokens, "inputTokens"),
        outputTokens: requireNumber(body.outputTokens, "outputTokens"),
        reasoningTokens: requireNumber(body.reasoningTokens, "reasoningTokens"),
        cacheReadTokens: requireNumber(body.cacheReadTokens, "cacheReadTokens"),
        cacheWriteTokens: requireNumber(body.cacheWriteTokens, "cacheWriteTokens"),
        reportedCost: asNumber(body.reportedCost),
        estimatedCost: requireNumber(body.estimatedCost, "estimatedCost"),
        latencyMs: asNumber(body.latencyMs),
        finishReason: asString(body.finishReason),
        status: requireString(body.status, "status"),
        errorKind: asString(body.errorKind),
        startedAt: requireNumber(body.startedAt, "startedAt"),
        completedAt: asNumber(body.completedAt),
      };
      insertCall(db, call);
      sendJson(res, 200, { ok: true, id: call.id });
      return;
    }

    if (pathname.startsWith("/api/")) {
      // Known area but no match
      if (method !== "GET" && method !== "POST") {
        methodNotAllowed(res);
        return;
      }
    }

    sendError(res, 404, "not_found", "Not found");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "body_too_large") {
      sendError(res, 413, "body_too_large", "Request body too large");
      return;
    }
    if (message === "invalid_json") {
      sendError(res, 400, "invalid_json", "Invalid JSON body");
      return;
    }
    if (message.startsWith("missing_or_invalid_")) {
      sendError(res, 400, "bad_request", message);
      return;
    }
    sendError(res, 500, "internal_error", "Internal server error");
  }
}

