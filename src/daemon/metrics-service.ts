import type { DatabaseSync } from "node:sqlite";

export function overviewMetrics(db: DatabaseSync) {
  const byTier = db.prepare(`
    SELECT tier, COUNT(*) as calls,
      SUM(input_tokens) as inputTokens,
      SUM(output_tokens) as outputTokens,
      SUM(cache_read_tokens) as cacheReadTokens,
      SUM(estimated_cost) as estimatedCost,
      SUM(reported_cost) as reportedCost,
      SUM(CASE WHEN status <> 'ok' THEN 1 ELSE 0 END) as failures
    FROM model_calls GROUP BY tier ORDER BY calls DESC`).all();

  const totalFromTier = (byTier as Array<{ calls?: number }>).reduce((a, r) => a + Number(r.calls ?? 0), 0);
  const tierShare = (byTier as Array<Record<string, unknown>>).map((t) => ({
    tier: t.tier,
    calls: Number(t.calls ?? 0),
    share: totalFromTier > 0 ? Number(t.calls ?? 0) / totalFromTier : 0,
  }));

  const byModel = db.prepare(`
    SELECT provider_id, model_id, tier, COUNT(*) as calls,
      AVG(latency_ms) as avgLatencyMs,
      SUM(input_tokens + output_tokens) as totalTokens,
      SUM(estimated_cost) as estimatedCost,
      SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) as successes,
      SUM(CASE WHEN status <> 'ok' THEN 1 ELSE 0 END) as failures
    FROM model_calls GROUP BY provider_id, model_id, tier ORDER BY calls DESC LIMIT 20`).all();

  const byAgent = db.prepare(`
    SELECT COALESCE(agent,'unknown') as agent, COUNT(*) as calls,
      SUM(input_tokens + output_tokens) as totalTokens,
      SUM(estimated_cost) as estimatedCost,
      SUM(CASE WHEN status <> 'ok' THEN 1 ELSE 0 END) as failures
    FROM model_calls GROUP BY COALESCE(agent,'unknown') ORDER BY calls DESC`).all();

  const byProject = db.prepare(`
    SELECT COALESCE(p.name, 'unassigned') as project, p.path as projectPath,
      COUNT(mc.id) as calls,
      SUM(mc.input_tokens + mc.output_tokens) as totalTokens,
      SUM(mc.estimated_cost) as estimatedCost,
      SUM(CASE WHEN mc.status <> 'ok' THEN 1 ELSE 0 END) as failures
    FROM model_calls mc
    LEFT JOIN tasks t ON t.id = mc.task_id
    LEFT JOIN projects p ON p.id = t.project_id
    GROUP BY p.id ORDER BY calls DESC LIMIT 20`).all();

  const failuresByKind = db.prepare(`
    SELECT COALESCE(error_kind, 'unknown') as kind, COUNT(*) as count
    FROM model_calls WHERE status <> 'ok'
    GROUP BY COALESCE(error_kind, 'unknown') ORDER BY count DESC`).all();

  const latencyRows = db
    .prepare("SELECT latency_ms as ms FROM model_calls WHERE latency_ms IS NOT NULL ORDER BY latency_ms ASC")
    .all() as Array<{ ms: number }>;
  const latency = (() => {
    if (latencyRows.length === 0) return { count: 0, avg: 0, p50: 0, p95: 0 };
    const vals = latencyRows.map((r) => Number(r.ms)).filter((n) => Number.isFinite(n));
    if (vals.length === 0) return { count: 0, avg: 0, p50: 0, p95: 0 };
    const sum = vals.reduce((a, b) => a + b, 0);
    const pick = (q: number) => vals[Math.min(vals.length - 1, Math.floor(q * vals.length))];
    return { count: vals.length, avg: sum / vals.length, p50: pick(0.5), p95: pick(0.95) };
  })();

  const daily = getTimeseries(db, 14).days;

  const recentDecisions = db.prepare(`
    SELECT * FROM decisions ORDER BY created_at DESC LIMIT 50`).all();

  const recentCalls = db.prepare(`
    SELECT * FROM model_calls ORDER BY started_at DESC LIMIT 50`).all();

  const hourly = db.prepare(`
    SELECT strftime('%Y-%m-%dT%H:00:00Z', started_at/1000, 'unixepoch') as hour,
      COUNT(*) as calls,
      SUM(input_tokens + output_tokens) as tokens,
      SUM(estimated_cost) as estimatedCost,
      SUM(CASE WHEN status <> 'ok' THEN 1 ELSE 0 END) as failures
    FROM model_calls
    WHERE started_at > ?
    GROUP BY hour ORDER BY hour ASC`).all(Date.now() - 24 * 60 * 60 * 1000);

  return {
    byTier,
    tierShare,
    byModel,
    byAgent,
    byProject,
    failuresByKind,
    latency,
    daily,
    recentDecisions,
    recentCalls,
    hourly,
  };
}

export function getTimeseries(db: DatabaseSync, days = 7): { days: Array<{ day: string; calls: number; tokens: number; cost: number; failures: number }> } {
  const since = Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000;
  const rows = db
    .prepare(
      `SELECT strftime('%Y-%m-%d', started_at/1000, 'unixepoch') as day,
              COUNT(*) as calls,
              SUM(input_tokens + output_tokens) as tokens,
              SUM(estimated_cost) as cost,
              SUM(CASE WHEN status <> 'ok' THEN 1 ELSE 0 END) as failures
       FROM model_calls WHERE started_at >= ?
       GROUP BY day ORDER BY day ASC`,
    )
    .all(since) as Array<{ day: string; calls: number; tokens: number; cost: number; failures: number }>;
  return { days: rows.map((r) => ({ day: r.day, calls: Number(r.calls ?? 0), tokens: Number(r.tokens ?? 0), cost: Number(r.cost ?? 0), failures: Number(r.failures ?? 0) })) };
}

export function listProjectsWithStats(db: DatabaseSync) {
  const projects = db.prepare(`SELECT * FROM projects ORDER BY updated_at DESC`).all() as Array<any>;
  return projects.map((p) => {
    const stats = db.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status IN ('queued','running','waiting','blocked') THEN 1 ELSE 0 END) as active,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
      FROM tasks WHERE project_id = ?`).get(p.id) as any;
    return { ...p, stats };
  });
}
