import { describe, expect, it, beforeEach } from "vitest";
import { openDatabase } from "../../../src/daemon/db.js";
import { overviewMetrics, getTimeseries, listProjectsWithStats } from "../../../src/daemon/metrics-service.js";

describe("overviewMetrics", () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    
    // Create required tables
    db.exec(`
      CREATE TABLE IF NOT EXISTS model_calls (
        id TEXT PRIMARY KEY,
        tier TEXT,
        provider_id TEXT,
        model_id TEXT,
        agent TEXT,
        task_id TEXT,
        input_tokens INTEGER DEFAULT 0,
        output_tokens INTEGER DEFAULT 0,
        reasoning_tokens INTEGER DEFAULT 0,
        cache_read_tokens INTEGER DEFAULT 0,
        cache_write_tokens INTEGER DEFAULT 0,
        estimated_cost REAL DEFAULT 0,
        reported_cost REAL,
        status TEXT DEFAULT 'ok',
        error_kind TEXT,
        latency_ms INTEGER,
        started_at INTEGER
      )
    `);
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        task_id TEXT,
        request_kind TEXT,
        origin TEXT,
        chosen_provider TEXT,
        chosen_model TEXT,
        chosen_tier TEXT,
        reason TEXT,
        estimated_input_tokens INTEGER,
        output_reserve INTEGER,
        context_window INTEGER,
        utilization REAL,
        rejected TEXT,
        local_lease TEXT,
        created_at INTEGER
      )
    `);
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT
      )
    `);
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT,
        path TEXT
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
      INSERT INTO model_calls (id, tier, input_tokens, output_tokens, reasoning_tokens, estimated_cost, reported_cost, cache_read_tokens, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", 100, 50, 10, 0.01, 0.01, 20, "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, input_tokens, output_tokens, reasoning_tokens, estimated_cost, reported_cost, cache_read_tokens, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", 200, 100, 20, 0.02, 0.02, 40, "ok");
    
    const metrics = overviewMetrics(db);
    expect(metrics.overview.totalCalls).toBe(2);
    expect(metrics.overview.totalTokens).toBe(300 + 150 + 30); // input + output + reasoning
    expect(metrics.overview.estimatedCost).toBe(0.03);
    expect(metrics.overview.reportedCost).toBe(0.03);
    expect(metrics.overview.cacheReadTokens).toBe(60);
  });

  it("calculates success rate", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, status)
      VALUES (?, ?, ?)
    `).run("call1", "paid", "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, status)
      VALUES (?, ?, ?)
    `).run("call2", "paid", "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, status)
      VALUES (?, ?, ?)
    `).run("call3", "paid", "error");
    
    const metrics = overviewMetrics(db);
    expect(metrics.overview.successRate).toBeCloseTo(2 / 3);
  });

  it("calculates cache hit rate", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, input_tokens, output_tokens, cache_read_tokens)
      VALUES (?, ?, ?, ?, ?)
    `).run("call1", "paid", 100, 50, 50);
    
    const metrics = overviewMetrics(db);
    // cacheReadTokens / (inputTokens + outputTokens)
    expect(metrics.overview.cacheHitRate).toBe(50 / 150);
  });

  it("groups by tier", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", 100, 50, 0.01, "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call2", "local", 200, 100, 0, "ok");
    
    const metrics = overviewMetrics(db);
    expect(metrics.byTier).toHaveLength(2);
    expect(metrics.tierShare).toHaveLength(2);
  });

  it("groups by category (coarse tier)", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier)
      VALUES (?, ?)
    `).run("call1", "paid");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier)
      VALUES (?, ?)
    `).run("call2", "local");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier)
      VALUES (?, ?)
    `).run("call3", "free:tier");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier)
      VALUES (?, ?)
    `).run("call4", "subscription:tier");
    
    const metrics = overviewMetrics(db);
    expect(metrics.byCategory).toBeDefined();
    expect(metrics.byCategory?.length).toBeGreaterThan(0);
  });

  it("groups by provider", () => {
    db.prepare(`
      INSERT INTO model_calls (id, provider_id, input_tokens, output_tokens, estimated_cost, status, cache_read_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "openai", 100, 50, 0.01, "ok", 10);
    
    db.prepare(`
      INSERT INTO model_calls (id, provider_id, input_tokens, output_tokens, estimated_cost, status, cache_read_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "anthropic", 200, 100, 0.02, "ok", 20);
    
    const metrics = overviewMetrics(db);
    expect(metrics.byProvider).toHaveLength(2);
  });

  it("groups by model", () => {
    db.prepare(`
      INSERT INTO model_calls (id, provider_id, model_id, tier, input_tokens, output_tokens, estimated_cost, status, latency_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "openai", "gpt-4", "paid", 100, 50, 0.01, "ok", 500);
    
    db.prepare(`
      INSERT INTO model_calls (id, provider_id, model_id, tier, input_tokens, output_tokens, estimated_cost, status, latency_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "openai", "gpt-3.5", "paid", 200, 100, 0.02, "ok", 300);
    
    const metrics = overviewMetrics(db);
    expect(metrics.byModel).toHaveLength(2);
  });

  it("groups by agent", () => {
    db.prepare(`
      INSERT INTO model_calls (id, agent, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call1", "orchestrator", 100, 50, 0.01, "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, agent, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call2", "coder", 200, 100, 0.02, "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, agent, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call3", null, 50, 25, 0.005, "ok");
    
    const metrics = overviewMetrics(db);
    expect(metrics.byAgent).toBeDefined();
  });

  it("groups by project", () => {
    db.prepare(`
      INSERT INTO projects (id, name, path)
      VALUES (?, ?, ?)
    `).run("proj1", "Project 1", "/path/to/proj1");
    
    db.prepare(`
      INSERT INTO tasks (id, project_id)
      VALUES (?, ?)
    `).run("task1", "proj1");
    
    db.prepare(`
      INSERT INTO model_calls (id, task_id, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("call1", "task1", 100, 50, 0.01, "ok");
    
    const metrics = overviewMetrics(db);
    expect(metrics.byProject).toBeDefined();
  });

  it("groups failures by kind", () => {
    db.prepare(`
      INSERT INTO model_calls (id, status, error_kind)
      VALUES (?, ?, ?)
    `).run("call1", "error", "rate_limit");
    
    db.prepare(`
      INSERT INTO model_calls (id, status, error_kind)
      VALUES (?, ?, ?)
    `).run("call2", "error", "rate_limit");
    
    db.prepare(`
      INSERT INTO model_calls (id, status, error_kind)
      VALUES (?, ?, ?)
    `).run("call3", "error", "timeout");
    
    const metrics = overviewMetrics(db);
    expect(metrics.failuresByKind).toBeDefined();
  });

  it("calculates latency statistics", () => {
    for (let i = 0; i < 100; i++) {
      db.prepare(`
        INSERT INTO model_calls (id, tier, latency_ms)
        VALUES (?, ?, ?)
      `).run(`call${i}`, "paid", 100 + i);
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
      INSERT INTO model_calls (id, tier, started_at, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", now, 100, 50, 0.01, "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, started_at, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", yesterday, 200, 100, 0.02, "error");
    
    const metrics = overviewMetrics(db);
    expect(metrics.daily).toBeDefined();
  });

  it("returns hourly timeseries (last 24h)", () => {
    const now = Date.now();
    
    for (let i = 0; i < 24; i++) {
      const hourAgo = now - i * 60 * 60 * 1000;
      db.prepare(`
        INSERT INTO model_calls (id, tier, started_at, input_tokens, output_tokens, estimated_cost, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(`call${i}`, "paid", hourAgo, 100, 50, 0.01, i % 10 === 0 ? "error" : "ok");
    }
    
    const metrics = overviewMetrics(db);
    expect(metrics.hourly).toBeDefined();
  });

  it("returns recent decisions", () => {
    const now = Date.now();
    
    for (let i = 0; i < 10; i++) {
      db.prepare(`
        INSERT INTO decisions (id, chosen_provider, chosen_model, chosen_tier, reason, estimated_input_tokens, output_reserve, context_window, utilization, rejected, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(`dec${i}`, "openai", "gpt-4", "paid", "best fit", 100, 50, 8192, 0.1, "[]", now - i * 1000);
    }
    
    const metrics = overviewMetrics(db);
    expect(metrics.recentDecisions).toBeDefined();
  });

  it("returns recent calls", () => {
    const now = Date.now();
    
    for (let i = 0; i < 10; i++) {
      db.prepare(`
        INSERT INTO model_calls (id, tier, started_at, input_tokens, output_tokens, estimated_cost, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(`call${i}`, "paid", now - i * 1000, 100, 50, 0.01, "ok");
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
        tier TEXT,
        provider_id TEXT,
        model_id TEXT,
        agent TEXT,
        task_id TEXT,
        input_tokens INTEGER DEFAULT 0,
        output_tokens INTEGER DEFAULT 0,
        reasoning_tokens INTEGER DEFAULT 0,
        cache_read_tokens INTEGER DEFAULT 0,
        cache_write_tokens INTEGER DEFAULT 0,
        estimated_cost REAL DEFAULT 0,
        reported_cost REAL,
        status TEXT DEFAULT 'ok',
        error_kind TEXT,
        latency_ms INTEGER,
        started_at INTEGER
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
      INSERT INTO model_calls (id, tier, started_at, input_tokens, output_tokens, reasoning_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", now, 100, 50, 10, 0.01, "ok");
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, started_at, input_tokens, output_tokens, reasoning_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call2", "paid", yesterday, 200, 100, 20, 0.02, "error");
    
    const result = getTimeseries(db, 7);
    expect(result.days).toHaveLength(2);
  });

  it("handles null values", () => {
    db.prepare(`
      INSERT INTO model_calls (id, tier, started_at, input_tokens, output_tokens, estimated_cost, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", Date.now(), null, null, null, "ok");
    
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
        name TEXT,
        path TEXT,
        updated_at INTEGER
      )
    `);
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        status TEXT
      )
    `);
  });

  it("returns empty array with no projects", () => {
    const result = listProjectsWithStats(db);
    expect(result).toEqual([]);
  });

  it("returns projects with stats", () => {
    db.prepare(`
      INSERT INTO projects (id, name, path, updated_at)
      VALUES (?, ?, ?, ?)
    `).run("proj1", "Project 1", "/path/to/proj1", Date.now());
    
    db.prepare(`
      INSERT INTO tasks (id, project_id, status)
      VALUES (?, ?, ?)
    `).run("task1", "proj1", "completed");
    
    db.prepare(`
      INSERT INTO tasks (id, project_id, status)
      VALUES (?, ?, ?)
    `).run("task2", "proj1", "running");
    
    db.prepare(`
      INSERT INTO tasks (id, project_id, status)
      VALUES (?, ?, ?)
    `).run("task3", "proj1", "failed");
    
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
      INSERT INTO projects (id, name, path, updated_at)
      VALUES (?, ?, ?, ?)
    `).run("proj1", "Empty Project", "/path/to/proj1", Date.now());
    
    const result = listProjectsWithStats(db);
    expect(result).toHaveLength(1);
    expect(result[0]?.stats?.total).toBe(0);
  });

  it("orders by updated_at DESC", () => {
    const now = Date.now();
    
    db.prepare(`
      INSERT INTO projects (id, name, path, updated_at)
      VALUES (?, ?, ?, ?)
    `).run("proj1", "Project 1", "/path1", now - 1000);
    
    db.prepare(`
      INSERT INTO projects (id, name, path, updated_at)
      VALUES (?, ?, ?, ?)
    `).run("proj2", "Project 2", "/path2", now);
    
    const result = listProjectsWithStats(db);
    expect(result[0]?.name).toBe("Project 2");
    expect(result[1]?.name).toBe("Project 1");
  });
});
