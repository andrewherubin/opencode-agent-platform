import { describe, expect, it, beforeEach } from "vitest";
import { openDatabase } from "../../../src/daemon/db.js";
import {
  createBudget,
  listBudgets,
  getBudget,
  deleteBudget,
  periodStartMs,
  computeSpend,
  recordSpend,
  getBudgetStatus,
  evaluateBudgets,
  getBlockedBudgetIds,
  type BudgetInput,
} from "../../../src/daemon/budget-service.js";

describe("periodStartMs", () => {
  const NOW = 1_700_000_000_000; // Fixed timestamp

  it("returns start of day for day period", () => {
    const result = periodStartMs("day", NOW);
    const expected = new Date(NOW);
    expected.setUTCHours(0, 0, 0, 0);
    expect(result).toBe(expected.getTime());
  });

  it("returns 7 days ago for week period", () => {
    const result = periodStartMs("week", NOW);
    expect(result).toBe(NOW - 7 * 24 * 60 * 60 * 1000);
  });

  it("returns start of month for month period", () => {
    const result = periodStartMs("month", NOW);
    const expected = new Date(NOW);
    expected.setUTCDate(1);
    expected.setUTCHours(0, 0, 0, 0);
    expect(result).toBe(expected.getTime());
  });

  it("returns null for total period", () => {
    const result = periodStartMs("total", NOW);
    expect(result).toBe(null);
  });

  it("returns null for unknown period", () => {
    const result = periodStartMs("unknown", NOW);
    expect(result).toBe(null);
  });

  it("uses Date.now() when now not provided", () => {
    const result = periodStartMs("day");
    expect(result).toBeDefined();
    expect(result!).toBeLessThanOrEqual(Date.now());
  });
});

describe("budget CRUD", () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    // Disable foreign key enforcement for unit tests
    db.exec("PRAGMA foreign_keys = OFF");
    // Create required tables
    db.exec(`
      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        scope_id TEXT,
        period TEXT NOT NULL,
        metric TEXT NOT NULL,
        limit_value REAL NOT NULL,
        warn_threshold REAL NOT NULL,
        critical_threshold REAL NOT NULL,
        enforce TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        data TEXT,
        dismissed_at INTEGER,
        created_at INTEGER NOT NULL
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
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
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        aggregate_type TEXT,
        aggregate_id TEXT,
        data TEXT,
        created_at INTEGER NOT NULL
      )
    `);
  });

  function createBudgetInput(overrides: Partial<BudgetInput> = {}): BudgetInput {
    return {
      scope: "global",
      period: "month",
      metric: "cost",
      limit: 100,
      ...overrides,
    };
  }

  describe("createBudget", () => {
    it("creates a budget with default thresholds", () => {
      const budget = createBudget(db, createBudgetInput());
      expect(budget.scope).toBe("global");
      expect(budget.period).toBe("month");
      expect(budget.metric).toBe("cost");
      expect(budget.limit_value).toBe(100);
      expect(budget.warn_threshold).toBe(0.8);
      expect(budget.critical_threshold).toBe(0.95);
      expect(budget.enforce).toBe("warn");
    });

    it("creates a budget with custom thresholds", () => {
      const budget = createBudget(db, createBudgetInput({
        warnThreshold: 0.5,
        criticalThreshold: 0.75,
        enforce: "block",
      }));
      expect(budget.warn_threshold).toBe(0.5);
      expect(budget.critical_threshold).toBe(0.75);
      expect(budget.enforce).toBe("block");
    });

    it("clamps thresholds to 0-1 range", () => {
      const budget = createBudget(db, createBudgetInput({
        warnThreshold: -0.5,
        criticalThreshold: 1.5,
      }));
      expect(budget.warn_threshold).toBe(0);
      expect(budget.critical_threshold).toBe(1);
    });

    it("handles invalid thresholds", () => {
      const budget = createBudget(db, createBudgetInput({
        warnThreshold: "invalid" as any,
        criticalThreshold: null as any,
      }));
      expect(budget.warn_threshold).toBe(0.8);
      expect(budget.critical_threshold).toBe(0.95);
    });

    it("creates a provider-scoped budget", () => {
      const budget = createBudget(db, createBudgetInput({
        scope: "provider",
        scopeID: "openai",
      }));
      expect(budget.scope).toBe("provider");
      expect(budget.scope_id).toBe("openai");
    });

    it("creates a model-scoped budget", () => {
      const budget = createBudget(db, createBudgetInput({
        scope: "model",
        scopeID: "openai/gpt-4",
      }));
      expect(budget.scope).toBe("model");
      expect(budget.scope_id).toBe("openai/gpt-4");
    });

    it("normalizes empty scopeID to null", () => {
      const budget = createBudget(db, createBudgetInput({
        scopeID: "",
      }));
      expect(budget.scope_id).toBe(null);
    });

    it("normalizes whitespace scopeID to null", () => {
      const budget = createBudget(db, createBudgetInput({
        scopeID: "   ",
      }));
      expect(budget.scope_id).toBe(null);
    });
  });

  describe("listBudgets", () => {
    it("returns empty array when no budgets", () => {
      const budgets = listBudgets(db);
      expect(budgets).toEqual([]);
    });

    it("returns all budgets", () => {
      createBudget(db, createBudgetInput({ period: "day" }));
      createBudget(db, createBudgetInput({ period: "month" }));
      
      const budgets = listBudgets(db);
      expect(budgets).toHaveLength(2);
    });

    it("orders by created_at DESC", () => {
      const b1 = createBudget(db, createBudgetInput());
      // Ensure different timestamp for b2
      const now = Date.now();
      while (Date.now() === now) { /* spin */ }
      const b2 = createBudget(db, createBudgetInput());
      
      const budgets = listBudgets(db);
      expect(budgets[0]?.id).toBe(b2.id);
      expect(budgets[1]?.id).toBe(b1.id);
    });
  });

  describe("getBudget", () => {
    it("returns budget by id", () => {
      const created = createBudget(db, createBudgetInput());
      const budget = getBudget(db, created.id);
      expect(budget?.id).toBe(created.id);
    });

    it("returns undefined for non-existent id", () => {
      const budget = getBudget(db, "non-existent");
      expect(budget).toBeUndefined();
    });
  });

  describe("deleteBudget", () => {
    it("returns true when deleted", () => {
      const created = createBudget(db, createBudgetInput());
      const result = deleteBudget(db, created.id);
      expect(result).toBe(true);
      
      const budget = getBudget(db, created.id);
      expect(budget).toBeUndefined();
    });

    it("returns false for non-existent id", () => {
      const result = deleteBudget(db, "non-existent");
      expect(result).toBe(false);
    });
  });
});

describe("computeSpend", () => {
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
        estimated_cost REAL DEFAULT 0,
        reported_cost REAL,
        started_at INTEGER
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        scope_id TEXT,
        period TEXT NOT NULL,
        metric TEXT NOT NULL,
        limit_value REAL NOT NULL,
        warn_threshold REAL NOT NULL,
        critical_threshold REAL NOT NULL,
        enforce TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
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
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
  });

  const NOW = 1_700_000_000_000;

  function insertCall(data: Partial<{
    tier: string;
    provider_id: string;
    model_id: string;
    agent: string;
    task_id: string;
    input_tokens: number;
    output_tokens: number;
    reasoning_tokens: number;
    estimated_cost: number;
    started_at: number;
  }> = {}) {
    const taskId = data.task_id ?? "task1";
    // Create project first to satisfy foreign key
    db.prepare(`
      INSERT OR IGNORE INTO projects (id, name, path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run("proj1", "Test Project", "/test", NOW, NOW);
    // Create task first to satisfy foreign key
    db.prepare(`
      INSERT OR IGNORE INTO tasks (id, project_id, title, created_at)
      VALUES (?, ?, ?, ?)
    `).run(taskId, "proj1", "Test Task", NOW);
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, agent, task_id, input_tokens, output_tokens, reasoning_tokens, estimated_cost, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `call-${Date.now()}-${Math.random()}`,
      data.tier ?? "paid",
      "chat",
      data.provider_id ?? "openai",
      data.model_id ?? "gpt-4",
      data.agent ?? "orchestrator",
      taskId,
      data.input_tokens ?? 100,
      data.output_tokens ?? 50,
      data.reasoning_tokens ?? 0,
      data.estimated_cost ?? 0.01,
      "ok",
      data.started_at ?? NOW,
    );
  }

  function createTestBudget(overrides: Partial<{
    scope: string;
    scope_id: string | null;
    period: string;
    metric: string;
  }> = {}) {
    return {
      id: "budget1",
      scope: overrides.scope ?? "global",
      scope_id: overrides.scope_id ?? null,
      period: overrides.period ?? "total",
      metric: overrides.metric ?? "cost",
      limit_value: 100,
      warn_threshold: 0.8,
      critical_threshold: 0.95,
      enforce: "warn",
      created_at: NOW,
      updated_at: NOW,
    };
  }

  it("returns zero spend with no calls", () => {
    const budget = createTestBudget();
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(0);
  });

  it("computes cost spend", () => {
    // Ensure foreign keys are disabled
    db.exec("PRAGMA foreign_keys = OFF");
    insertCall({ estimated_cost: 0.5, tier: "paid" });
    insertCall({ estimated_cost: 0.3, tier: "paid" });
    
    const budget = createTestBudget({ metric: "cost" });
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(0.8);
  });

  it("computes token spend", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    insertCall({ input_tokens: 100, output_tokens: 50, reasoning_tokens: 10, tier: "paid" });
    insertCall({ input_tokens: 200, output_tokens: 100, reasoning_tokens: 20, tier: "paid" });
    
    const budget = createTestBudget({ metric: "tokens" });
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(480);
  });

  it("filters by period", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    const oldCall = NOW - 30 * 24 * 60 * 60 * 1000;
    insertCall({ estimated_cost: 1.0, started_at: oldCall });
    insertCall({ estimated_cost: 0.5, started_at: NOW });
    
    const budget = createTestBudget({ period: "day", metric: "cost" });
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(0.5);
  });

  it("returns periodStart for time-based periods", () => {
    const budget = createTestBudget({ period: "day" });
    const result = computeSpend(db, budget, NOW);
    expect(result.periodStart).toBeDefined();
  });

  it("returns null periodStart for total period", () => {
    const budget = createTestBudget({ period: "total" });
    const result = computeSpend(db, budget, NOW);
    expect(result.periodStart).toBe(null);
  });

  it("filters by provider scope", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    insertCall({ provider_id: "openai", estimated_cost: 0.5, tier: "paid" });
    insertCall({ provider_id: "anthropic", estimated_cost: 0.3, tier: "paid" });
    
    const budget = createTestBudget({ scope: "provider", scope_id: "openai", metric: "cost" });
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(0.5);
  });

  it("filters by model scope", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    insertCall({ model_id: "gpt-4", estimated_cost: 0.5, tier: "paid" });
    insertCall({ model_id: "claude-3", estimated_cost: 0.3, tier: "paid" });
    
    const budget = createTestBudget({ scope: "model", scope_id: "gpt-4", metric: "cost" });
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(0.5);
  });

  it("filters by agent scope", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    insertCall({ agent: "orchestrator", estimated_cost: 0.5, tier: "paid" });
    insertCall({ agent: "coder", estimated_cost: 0.3, tier: "paid" });
    
    const budget = createTestBudget({ scope: "agent", scope_id: "orchestrator", metric: "cost" });
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(0.5);
  });

  it("filters by task scope", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    insertCall({ task_id: "task1", estimated_cost: 0.5, tier: "paid" });
    insertCall({ task_id: "task2", estimated_cost: 0.3, tier: "paid" });
    
    const budget = createTestBudget({ scope: "task", scope_id: "task1", metric: "cost" });
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(0.5);
  });

  it("cost spend only counts paid tier", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    insertCall({ estimated_cost: 0.5, tier: "paid" });
    insertCall({ estimated_cost: 0.3, tier: "local" });
    
    const budget = createTestBudget({ metric: "cost" });
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(0.5);
  });

  it("token spend counts all tiers", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    insertCall({ input_tokens: 100, output_tokens: 50, tier: "paid" });
    insertCall({ input_tokens: 200, output_tokens: 100, tier: "local" });
    
    const budget = createTestBudget({ metric: "tokens" });
    const result = computeSpend(db, budget, NOW);
    expect(result.spend).toBe(450);
  });
});

describe("recordSpend", () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        aggregate_type TEXT,
        aggregate_id TEXT,
        data TEXT,
        created_at INTEGER NOT NULL
      )
    `);
  });

  it("records spend event", () => {
    recordSpend(db, "budget1", 50, "manual adjustment");
    
    const events = db.prepare("SELECT * FROM events").all();
    expect(events).toHaveLength(1);
    const event = events[0] as any;
    expect(event.type).toBe("budget.spend_recorded");
    expect(event.aggregate_type).toBe("budget");
    expect(event.aggregate_id).toBe("budget1");
  });

  it("records spend without note", () => {
    recordSpend(db, "budget1", 50);
    
    const events = db.prepare("SELECT * FROM events").all();
    expect(events).toHaveLength(1);
    const data = JSON.parse((events[0] as any).data);
    expect(data.note).toBe(null);
  });
});

describe("getBudgetStatus", () => {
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
        estimated_cost REAL DEFAULT 0,
        reported_cost REAL,
        started_at INTEGER
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        scope_id TEXT,
        period TEXT NOT NULL,
        metric TEXT NOT NULL,
        limit_value REAL NOT NULL,
        warn_threshold REAL NOT NULL,
        critical_threshold REAL NOT NULL,
        enforce TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
  });

  const NOW = 1_700_000_000_000;

  it("calculates status with no spend", () => {
    const budget = {
      id: "budget1",
      scope: "global",
      scope_id: null,
      period: "total",
      metric: "cost",
      limit_value: 100,
      warn_threshold: 0.8,
      critical_threshold: 0.95,
      enforce: "warn",
      created_at: NOW,
      updated_at: NOW,
    };
    const status = getBudgetStatus(db, budget, NOW);
    expect(status.spend).toBe(0);
    expect(status.remaining).toBe(100);
    expect(status.ratio).toBe(0);
    expect(status.exceeded).toBe(false);
    expect(status.warn).toBe(false);
    expect(status.critical).toBe(false);
  });

  it("calculates warn status", () => {
    const budget = {
      id: "budget1",
      scope: "global",
      scope_id: null,
      period: "total",
      metric: "tokens",
      limit_value: 1000,
      warn_threshold: 0.8,
      critical_threshold: 0.95,
      enforce: "warn",
      created_at: NOW,
      updated_at: NOW,
    };
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, reasoning_tokens, status, started_at)
      VALUES ('call1', 'paid', 'chat', 'openai', 'gpt-4', 800, 50, 0, 'ok', ${NOW})
    `).run();
    
    const status = getBudgetStatus(db, budget, NOW);
    expect(status.spend).toBe(850);
    expect(status.ratio).toBe(0.85);
    expect(status.warn).toBe(true);
    expect(status.critical).toBe(false);
  });

  it("calculates critical status", () => {
    const budget = {
      id: "budget1",
      scope: "global",
      scope_id: null,
      period: "total",
      metric: "tokens",
      limit_value: 1000,
      warn_threshold: 0.8,
      critical_threshold: 0.95,
      enforce: "warn",
      created_at: NOW,
      updated_at: NOW,
    };
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, reasoning_tokens, status, started_at)
      VALUES ('call1', 'paid', 'chat', 'openai', 'gpt-4', 950, 50, 0, 'ok', ${NOW})
    `).run();
    
    const status = getBudgetStatus(db, budget, NOW);
    expect(status.ratio).toBe(1);
    expect(status.critical).toBe(true);
    expect(status.warn).toBe(true);
  });

  it("calculates exceeded status", () => {
    const budget = {
      id: "budget1",
      scope: "global",
      scope_id: null,
      period: "total",
      metric: "tokens",
      limit_value: 1000,
      warn_threshold: 0.8,
      critical_threshold: 0.95,
      enforce: "warn",
      created_at: NOW,
      updated_at: NOW,
    };
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, reasoning_tokens, status, started_at)
      VALUES ('call1', 'paid', 'chat', 'openai', 'gpt-4', 1200, 0, 0, 'ok', ${NOW})
    `).run();
    
    const status = getBudgetStatus(db, budget, NOW);
    expect(status.exceeded).toBe(true);
  });

  it("handles infinite ratio for spend without limit", () => {
    const budget = {
      id: "budget1",
      scope: "global",
      scope_id: null,
      period: "total",
      metric: "cost",
      limit_value: 0,
      warn_threshold: 0.8,
      critical_threshold: 0.95,
      enforce: "warn",
      created_at: NOW,
      updated_at: NOW,
    };
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, estimated_cost, status, started_at)
      VALUES ('call1', 'paid', 'chat', 'openai', 'gpt-4', 10, 'ok', ${NOW})
    `).run();
    
    const status = getBudgetStatus(db, budget, NOW);
    expect(status.ratio).toBe(Infinity);
    expect(status.exceeded).toBe(true);
  });
});

describe("getBlockedBudgetIds", () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
  });

  it("returns empty array when no setting", () => {
    const result = getBlockedBudgetIds(db);
    expect(result).toEqual([]);
  });

  it("returns empty array for invalid JSON", () => {
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "budget.blocked", "invalid json", Date.now(),
    );
    const result = getBlockedBudgetIds(db);
    expect(result).toEqual([]);
  });

  it("returns empty array for non-array value", () => {
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "budget.blocked", JSON.stringify({ key: "value" }), Date.now(),
    );
    const result = getBlockedBudgetIds(db);
    expect(result).toEqual([]);
  });

  it("returns blocked budget ids", () => {
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "budget.blocked", JSON.stringify(["budget1", "budget2"]), Date.now(),
    );
    const result = getBlockedBudgetIds(db);
    expect(result).toEqual(["budget1", "budget2"]);
  });

  it("filters non-string values", () => {
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "budget.blocked", JSON.stringify(["budget1", 123, null]), Date.now(),
    );
    const result = getBlockedBudgetIds(db);
    expect(result).toEqual(["budget1"]);
  });
});

describe("evaluateBudgets", () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(":memory:");
    db.exec(`
      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        scope_id TEXT,
        period TEXT NOT NULL,
        metric TEXT NOT NULL,
        limit_value REAL NOT NULL,
        warn_threshold REAL NOT NULL,
        critical_threshold REAL NOT NULL,
        enforce TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        data TEXT,
        dismissed_at INTEGER,
        created_at INTEGER NOT NULL
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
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
        estimated_cost REAL DEFAULT 0,
        reported_cost REAL,
        started_at INTEGER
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
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
  });

  const NOW = 1_700_000_000_000;

  it("returns empty result when no budgets", () => {
    const result = evaluateBudgets(db, NOW);
    expect(result.alertIds).toEqual([]);
    expect(result.blockedBudgetIds).toEqual([]);
    expect(result.statuses).toEqual([]);
  });

  it("creates alert for exceeded budget", () => {
    db.prepare(`
      INSERT INTO budgets (id, scope, scope_id, period, metric, limit_value, warn_threshold, critical_threshold, enforce, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("budget1", "global", null, "total", "tokens", 1000, 0.8, 0.95, "warn", NOW, NOW);
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 1200, 0, "ok", NOW);
    
    const result = evaluateBudgets(db, NOW);
    expect(result.alertIds).toHaveLength(1);
    expect(result.statuses).toHaveLength(1);
    expect(result.statuses[0]?.exceeded).toBe(true);
  });

  it("blocks budget with enforce=block", () => {
    db.prepare(`
      INSERT INTO budgets (id, scope, scope_id, period, metric, limit_value, warn_threshold, critical_threshold, enforce, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("budget1", "global", null, "total", "tokens", 1000, 0.8, 0.95, "block", NOW, NOW);
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 1200, 0, "ok", NOW);
    
    const result = evaluateBudgets(db, NOW);
    expect(result.blockedBudgetIds).toContain("budget1");
  });

  it("does not duplicate alerts within dedupe window", () => {
    db.prepare(`
      INSERT INTO budgets (id, scope, scope_id, period, metric, limit_value, warn_threshold, critical_threshold, enforce, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("budget1", "global", null, "total", "tokens", 1000, 0.8, 0.95, "warn", NOW, NOW);
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 1200, 0, "ok", NOW);
    
    // First evaluation creates alert
    evaluateBudgets(db, NOW);
    
    // Second evaluation should not create duplicate
    const result = evaluateBudgets(db, NOW + 1000);
    expect(result.alertIds).toHaveLength(0);
  });

  it("creates critical alert when near limit", () => {
    db.prepare(`
      INSERT INTO budgets (id, scope, scope_id, period, metric, limit_value, warn_threshold, critical_threshold, enforce, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("budget1", "global", null, "total", "tokens", 1000, 0.8, 0.95, "warn", NOW, NOW);
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 950, 0, "ok", NOW);
    
    const result = evaluateBudgets(db, NOW);
    expect(result.alertIds).toHaveLength(1);
    expect(result.statuses[0]?.critical).toBe(true);
  });

  it("creates warning alert when over warn threshold", () => {
    db.prepare(`
      INSERT INTO budgets (id, scope, scope_id, period, metric, limit_value, warn_threshold, critical_threshold, enforce, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("budget1", "global", null, "total", "tokens", 1000, 0.8, 0.95, "warn", NOW, NOW);
    
    db.prepare(`
      INSERT INTO model_calls (id, tier, request_kind, provider_id, model_id, input_tokens, output_tokens, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("call1", "paid", "chat", "openai", "gpt-4", 850, 0, "ok", NOW);
    
    const result = evaluateBudgets(db, NOW);
    expect(result.alertIds).toHaveLength(1);
    expect(result.statuses[0]?.warn).toBe(true);
    expect(result.statuses[0]?.critical).toBe(false);
  });
});
