import { describe, expect, it, beforeEach } from "vitest";
import { openDatabase } from "../../../src/daemon/db.js";
import { overviewMetrics, getTimeseries, listProjectsWithStats } from "../../../src/daemon/metrics-service.js";

describe("overviewMetrics", () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    
    // Create required tables matching migrations.ts schema
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        settings TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        parent_task_id TEXT,
        root_task_id TEXT,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        task_id TEXT,
        request_kind TEXT NOT NULL,
        origin TEXT NOT NULL DEFAULT 'user',
        chosen_provider TEXT NOT NULL,
        chosen_model TEXT NOT NULL,
        chosen_tier TEXT NOT NULL,
        reason TEXT NOT NULL,
        estimated_input_tokens INTEGER,
        output_reserve INTEGER,
        context_window INTEGER,
        utilization REAL NOT NULL,
        rejected TEXT NOT NULL DEFAULT '[]',
        local_lease TEXT,
        created_at INTEGER NOT NULL
      )
    `);
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS model_calls (
        id TEXT PRIMARY KEY,
        decision_id TEXT REFERENCES decisions(id) ON DELETE SET NULL,
        session_id TEXT,
        task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        agent TEXT,
        request_kind TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        tier TEXT NOT NULL,
        origin TEXT NOT NULL DEFAULT 'user',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        reported_cost REAL,
        estimated_cost REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER,
        finish_reason TEXT,
        status TEXT NOT NULL DEFAULT 'ok',
        error_kind TEXT,
        started_at INTEGER NOT NULL,
        completed_at INTEGER
      )
    `);
  });

  it("returns empty metrics with no data", () => {
    const metrics = overviewMetrics(db);
    expect(metrics.overview.totalCalls).toBe(0);
    expect(metrics.overview.totalTokens).toBe(0);
    expect(metrics.overview.estimatedCost).toBe(0);
  });

  it("calculates totals from model_calls", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, reasoning_tokens, estimated_cost, reported_cost, cache_read_tokens, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 100, 50, 10, 0.01, 0.01, 20, "ok", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, reasoning_tokens, estimated_cost, reported_cost, cache_read_tokens, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", "chat", "openai", "gpt-4", 200, 100, 20, 0.02, 0.02, 40, "ok", Date.now());
    
    const metrics = overviewMetrics(db);
    expect(metrics.overview.totalCalls).toBe(2);
    expect(metrics.overview.totalTokens).toBe(450); // input + output (not reasoning)
    expect(metrics.overview.estimatedCost).toBe(0.03);
    expect(metrics.overview.reportedCost).toBe(0.03);
    expect(metrics.overview.cacheReadTokens).toBe(60);
  });

  it("calculates success rate", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", "ok", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", "chat", "openai", "gpt-4", "ok", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("call3", "paid", "chat", "openai", "gpt-4", "error", Date.now());
    
    const metrics = overviewMetrics(db);
    expect(metrics.overview.successRate).toBeCloseTo(2 / 3);
  });

  it("calculates cache hit rate", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, cache_read_tokens, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 100, 50, 50, Date.now());
    
    const metrics = overviewMetrics(db);
    // cacheReadTokens / (inputTokens + outputTokens)
    expect(metrics.overview.cacheHitRate).toBe(50 / 150);
  });

  it("groups by tier", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, estimated_cost, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 100, 50, 0.01, "ok", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, estimated_cost, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "local", "chat", "local", "llama", 200, 100, 0, "ok", Date.now());
    
    const metrics = overviewMetrics(db);
    expect(metrics.byTier).toHaveLength(2);
    expect(metrics.tierShare).toHaveLength(2);
  });

  it("groups by category (coarse tier)", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call2", "local", "chat", "local", "llama", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call3", "free:tier", "chat", "free", "model", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call4", "subscription:tier", "chat", "sub", "model", Date.now());
    
    const metrics = overviewMetrics(db);
    expect(metrics.byCategory).toBeDefined();
    expect(metrics.byCategory?.length).toBeGreaterThan(0);
  });

  it("groups by provider", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, estimated_cost, status, cache_read_tokens, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 100, 50, 0.01, "ok", 10, Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, estimated_cost, status, cache_read_tokens, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", "chat", "anthropic", "claude-3", 200, 100, 0.02, "ok", 20, Date.now());
    
    const metrics = overviewMetrics(db);
    expect(metrics.byProvider).toHaveLength(2);
  });

  it("groups by model", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, estimated_cost, status, latency_ms, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 100, 50, 0.01, "ok", 500, Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, estimated_cost, status, latency_ms, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", "chat", "openai", "gpt-3.5", 200, 100, 0.02, "ok", 300, Date.now());
    
    const metrics = overviewMetrics(db);
    expect(metrics.byModel).toHaveLength(2);
  });

  it("groups by agent", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, agent, input_tokens, output_tokens, estimated_cost, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", "orchestrator", 100, 50, 0.01, "ok", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, agent, input_tokens, output_tokens, estimated_cost, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", "chat", "openai", "gpt-4", "coder", 200, 100, 0.02, "ok", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, agent, input_tokens, output_tokens, estimated_cost, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call3", "paid", "chat", "openai", "gpt-4", null, 50, 25, 0.005, "ok", Date.now());
    
    const metrics = overviewMetrics(db);
    expect(metrics.byAgent).toBeDefined();
  });

  it("groups by project", () => {
    db.prepare(`
      INSERT INTO projects (id, name, path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run("proj1", "Project 1", "/path/to/proj1", Date.now(), Date.now());
    
    db.prepare(`
      INSERT INTO tasks (id, project_id, title, goal, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("task1", "proj1", "Test", "Test", "queued", Date.now(), Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, task_id, input_tokens, output_tokens, estimated_cost, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", "task1", 100, 50, 0.01, "ok", Date.now());
    
    const metrics = overviewMetrics(db);
    expect(metrics.byProject).toBeDefined();
  });

  it("groups failures by kind", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, status, error_kind, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", "error", "rate_limit", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, status, error_kind, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", "chat", "openai", "gpt-4", "error", "rate_limit", Date.now());
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, status, error_kind, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call3", "paid", "chat", "openai", "gpt-4", "error", "timeout", Date.now());
    
    const metrics = overviewMetrics(db);
    expect(metrics.failuresByKind).toBeDefined();
  });

  it("calculates latency statistics", () => {
    for (let i = 0; i < 100; i++) {
      db.prepare(`
        INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, latency_ms, started_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(`call${i}`, "paid", "chat", "openai", "gpt-4", 100 + i, Date.now());
    }
    
    const metrics = overviewMetrics(db);
    expect(metrics.latency.count).toBe(100);
    expect(metrics.latency.avg).toBeCloseTo(149.5);
    expect(metrics.latency.p50).toBeDefined();
    expect(metrics.latency.p95).toBeDefined();
  });

  it("handles no latency data", () => {
    const metrics = overviewMetrics(db);
    expect(metrics.latency.count).toBe(0);
    expect(metrics.latency.avg).toBe(0);
    expect(metrics.latency.p50).toBe(0);
    expect(metrics.latency.p95).toBe(0);
  });

  it("returns daily timeseries", () => {
    const now = Date.now();
    const yesterday = now - 24 * 60 * 60 * 1000;
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", now, 100, 50, 0.01, "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", "chat", "openai", "gpt-4", yesterday, 200, 100, 0.02, "error");
    
    const metrics = overviewMetrics(db);
    expect(metrics.daily).toBeDefined();
  });

  it("returns hourly timeseries (last 24h)", () => {
    const now = Date.now();
    
    for (let i = 0; i < 24; i++) {
      const hourAgo = now - i * 60 * 60 * 1000;
      db.prepare(`
        INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at, input_tokens, output_tokens, estimated_cost, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(`call${i}`, "paid", "chat", "openai", "gpt-4", hourAgo, 100, 50, 0.01, i % 10 === 0 ? "error" : "ok");
    }
    
    const metrics = overviewMetrics(db);
    expect(metrics.hourly).toBeDefined();
  });

  it("returns recent decisions", () => {
    const now = Date.now();
    
    for (let i = 0; i < 10; i++) {
      db.prepare(`
        INSERT INTO decisions (id, session_id, task_id, request_kind, chosen_provider, chosen_model, chosen_tier, reason, estimated_input_tokens, output_reserve, context_window, utilization, rejected, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(`dec${i}`, null, null, "chat", "openai", "gpt-4", "paid", "best fit", 100, 50, 8192, 0.1, "[]", now - i * 1000);
    }
    
    const metrics = overviewMetrics(db);
    expect(metrics.recentDecisions).toBeDefined();
  });

  it("returns recent calls", () => {
    const now = Date.now();
    
    for (let i = 0; i < 10; i++) {
      db.prepare(`
        INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at, input_tokens, output_tokens, estimated_cost, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(`call${i}`, "paid", "chat", "openai", "gpt-4", now - i * 1000, 100, 50, 0.01, "ok");
    }
    
    const metrics = overviewMetrics(db);
    expect(metrics.recentCalls).toBeDefined();
  });
});

describe("getTimeseries", () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS model_calls (
        id TEXT PRIMARY KEY,
        decision_id TEXT,
        session_id TEXT,
        task_id TEXT,
        agent TEXT,
        request_kind TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        tier TEXT NOT NULL,
        origin TEXT NOT NULL DEFAULT 'user',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        reported_cost REAL,
        estimated_cost REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER,
        finish_reason TEXT,
        status TEXT NOT NULL DEFAULT 'ok',
        error_kind TEXT,
        started_at INTEGER NOT NULL,
        completed_at INTEGER
      )
    `);
  });

  it("returns empty timeseries with no data", () => {
    const result = getTimeseries(db, 7);
    expect(result.days).toEqual([]);
  });

  it("returns timeseries grouped by day", () => {
    const now = Date.now();
    const yesterday = now - 24 * 60 * 60 * 1000;
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at, input_tokens, output_tokens, reasoning_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", now, 100, 50, 10, 0.01, "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at, input_tokens, output_tokens, reasoning_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", "chat", "openai", "gpt-4", yesterday, 200, 100, 20, 0.02, "error");
    
    const result = getTimeseries(db, 7);
    expect(result.days).toHaveLength(2);
  });

  it.skip("handles null values", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, started_at, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", Date.now(), null, null, null, "ok");
    
    const result = getTimeseries(db, 7);
    expect(result.days).toHaveLength(1);
    expect(result.days[0]?.calls).toBe(1);
  });

  it("handles negative days parameter", () => {
    const result = getTimeseries(db, -1);
    expect(result.days).toEqual([]);
  });

  it("handles zero days parameter", () => {
    const result = getTimeseries(db, 0);
    expect(result.days).toEqual([]);
  });
});

describe("listProjectsWithStats", () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        settings TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        parent_task_id TEXT,
        root_task_id TEXT,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
  });

  it("returns empty array with no projects", () => {
    const result = listProjectsWithStats(db);
    expect(result).toEqual([]);
  });

  it("returns projects with stats", () => {
    db.prepare(`
      INSERT INTO projects (id, name, path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run("proj1", "Project 1", "/path/to/proj1", Date.now(), Date.now());
    
    db.prepare(`
      INSERT INTO tasks (id, project_id, title, goal, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("task1", "proj1", "Task 1", "Goal 1", "completed", Date.now(), Date.now());
    
    db.prepare(`
      INSERT INTO tasks (id, project_id, title, goal, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("task2", "proj1", "Task 2", "Goal 2", "running", Date.now(), Date.now());
    
    db.prepare(`
      INSERT INTO tasks (id, project_id, title, goal, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("task3", "proj1", "Task 3", "Goal 3", "failed", Date.now(), Date.now());
    
    const result = listProjectsWithStats(db);
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe("Project 1");
    expect(result[0]?.stats).toBeDefined();
    expect(result[0]?.stats?.total).toBe(3);
    expect(result[0]?.stats?.completed).toBe(1);
    expect(result[0]?.stats?.active).toBe(1);
    expect(result[0]?.stats?.failed).toBe(1);
  });

  it("handles projects with no tasks", () => {
    db.prepare(`
      INSERT INTO projects (id, name, path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run("proj1", "Empty Project", "/path/to/proj1", Date.now(), Date.now());
    
    const result = listProjectsWithStats(db);
    expect(result).toHaveLength(1);
    expect(result[0]?.stats?.total).toBe(0);
  });

  it("orders by updated_at DESC", () => {
    const now = Date.now();
    
    db.prepare(`
      INSERT INTO projects (id, name, path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run("proj1", "Project 1", "/path1", now - 2000, now - 1000);
    
    db.prepare(`
      INSERT INTO projects (id, name, path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run("proj2", "Project 2", "/path2", now - 1000, now);
    
    const result = listProjectsWithStats(db);
    expect(result[0]?.name).toBe("Project 2");
    expect(result[1]?.name).toBe("Project 1");
  });
});
