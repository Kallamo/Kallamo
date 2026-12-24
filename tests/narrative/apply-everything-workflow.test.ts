import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openFullSchemaDatabase, type FullSchemaDatabase } from '../database/full-schema-harness';
import { setWorkspaceExperienceMode } from '../../src/main/features/narrative/mode-orchestration';
import { RoleplaySystem } from '../../src/main/features/narrative/roleplay-system';
import { emptyApplyEverythingReport } from '../../src/main/features/narrative/apply-everything';

const require = createRequire(import.meta.url);
const WORKSPACE = 'apply-everything-workflow';

describe('Apply Everything workflow integration', () => {
  let harness: FullSchemaDatabase;
  let db: any;
  let workflow: any;
  const cached = new Map<string, any>();

  beforeEach(() => {
    harness = openFullSchemaDatabase();
    db = harness.db;
    const insert = db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES (?, ?, ?, ?, '[]', '', '{}', 'confirmed', 1, 1)`);
    insert.run('elias', WORKSPACE, 'Characters', 'Elias');
    insert.run('tess', WORKSPACE, 'Characters', 'Tess');
    insert.run('guild', WORKSPACE, 'Factions', 'Guild');
    insert.run('gate', WORKSPACE, 'Locations', 'Gate');
    setWorkspaceExperienceMode(db, WORKSPACE, 'roleplay');
    const roleplay = new RoleplaySystem(db);
    roleplay.saveSettings(WORKSPACE, { playerEntityId: 'elias', locationEntityId: 'gate', autoApplyAll: true });
    roleplay.saveScene(WORKSPACE, { locationId: 'gate', participantIds: ['elias'] });

    const databasePath = require.resolve('../../src/main/database.js');
    cached.set(databasePath, require.cache[databasePath]);
    require.cache[databasePath] = { exports: db } as any;
    const rolePath = require.resolve('../../src/main/features/ai-engine/role-resolver.js');
    cached.set(rolePath, require.cache[rolePath]);
    const role = require(rolePath);
    require.cache[rolePath]!.exports = {
      ...role,
      resolveAiEngineRole: () => ({ executor: { apiProfileId: 'profile', model: 'test-model' } }),
    };
    const llmPath = require.resolve('../../src/main/features/llm/llm.service.js');
    cached.set(llmPath, require.cache[llmPath]);
    const llm = require(llmPath);
    require.cache[llmPath]!.exports = { ...llm, sendApiRequest: async () => '{}' };
    const workflowPath = require.resolve('../../src/main/workflow-runner.js');
    cached.set(workflowPath, require.cache[workflowPath]);
    delete require.cache[workflowPath];
    workflow = require(workflowPath);
  });

  afterEach(() => {
    for (const [path, module] of cached) {
      if (module) require.cache[path] = module;
      else delete require.cache[path];
    }
    cached.clear();
    harness.close();
  });

  test('drains current-turn proposals before filling new sheets', async () => {
    const calls: string[] = [];
    const scopes: any[] = [];
    const drain = (_db: any, _workspaceId: string, options: any) => {
      calls.push('drain');
      scopes.push(options);
      return emptyApplyEverythingReport();
    };
    const fill = () => {
      calls.push('fill');
      return [];
    };
    await workflow.updateRoleplayStateWithSystemAi({
      workspaceId: WORKSPACE, provenanceId: 'turn-one', userMessage: 'Elias enters.',
      narrativeResponse: '{}', drain, fill,
    });
    expect(calls.indexOf('drain')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('drain')).toBeLessThan(calls.indexOf('fill'));
    expect(scopes[0]).toMatchObject({ provenanceId: 'turn-one' });
  });

  test('redirects merged introductions and entity references', () => {
    const handoff = {
      narrativeIntroductions: [
        { entityId: 'source', created: true },
        { entityId: 'target', created: true },
      ],
      referenceIds: new Map([['ref', 'source']]),
      allowedEntityIds: new Set(['source']),
      actorIds: new Set(['source']),
    };
    workflow.redirectApplyEverythingHandoff(handoff, [{ sourceId: 'source', targetId: 'target' }]);
    expect(handoff.narrativeIntroductions).toEqual([{ entityId: 'target', created: false }]);
    expect(handoff.referenceIds.get('ref')).toBe('target');
    expect([...handoff.allowedEntityIds]).toEqual(['target']);
    expect([...handoff.actorIds]).toEqual(['target']);
  });
});
