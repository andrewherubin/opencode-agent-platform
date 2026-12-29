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

  return { byTier, byModel, byAgent, recentDecisions, recentCalls, hourly };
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
