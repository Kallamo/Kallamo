const SCOPE = 'scenario-opening';

function closedBy(db, workspaceId) {
  const row = db.prepare('SELECT valueJson FROM workspace_ui_state WHERE workspaceId = ? AND scope = ?').get(workspaceId, SCOPE);
  try { return row ? JSON.parse(row.valueJson)?.closedBy || null : null; } catch { return null; }
}

// Undoing or excluding the reply that ended the first scene opens the Scenario again.
function isScenarioOpen(db, workspaceId) {
  const originId = closedBy(db, workspaceId);
  if (!originId) return true;
  return !db.prepare('SELECT 1 FROM messages WHERE id = ? AND COALESCE(excluded, 0) = 0').get(originId);
}

function closeScenarioOpening(db, workspaceId, originId) {
  if (!workspaceId || !originId || !isScenarioOpen(db, workspaceId)) return false;
  db.prepare(`
    INSERT INTO workspace_ui_state (workspaceId, scope, valueJson, updatedAt) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspaceId, scope) DO UPDATE SET valueJson = excluded.valueJson, updatedAt = excluded.updatedAt
  `).run(workspaceId, SCOPE, JSON.stringify({ closedBy: originId }), Date.now());
  return true;
}

/** The Scenario the narrator reads, while the story is still in its first scene. */
function openingScenario(db, workspaceId, settings) {
  const name = String(settings?.scenarioName || '').trim();
  const summary = String(settings?.scenarioSummary || '').trim();
  if (!name && !summary) return null;
  return isScenarioOpen(db, workspaceId) ? { name, summary } : null;
}

module.exports = { isScenarioOpen, closeScenarioOpening, openingScenario };
