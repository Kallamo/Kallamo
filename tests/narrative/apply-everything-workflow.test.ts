import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openFullSchemaDatabase, type FullSchemaDatabase } from '../database/full-schema-harness';
import { setWorkspaceExperienceMode } from '../../src/main/features/narrative/mode-orchestration';
import { RoleplaySystem } from '../../src/main/features/narrative/roleplay-system';
import { NarrativeStateSystem, type ExtractedNarrativeEvent } from '../../src/main/features/narrative/narrative-state';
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
    require.cache[databasePath] = { id: databasePath, filename: databasePath, loaded: true, exports: db } as any;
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
    const entitiesPath = require.resolve('../../src/main/entities.js');
    cached.set(entitiesPath, require.cache[entitiesPath]);
    delete require.cache[entitiesPath];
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

  test('applies Review enrichment immediately but leaves Locked sheets pending', () => {
    const pending = { data: { description: { value: 'Before' } } };
    const insert = db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES (?, ?, 'Characters', ?, '[]', '', ?, 'confirmed', 1, 1)`);
    insert.run('review-sheet', WORKSPACE, 'Review', JSON.stringify({ aiPolicy: 'review', _enrichPending: pending }));
    insert.run('locked-sheet', WORKSPACE, 'Locked', JSON.stringify({ aiPolicy: 'locked', _enrichPending: pending }));
    const review = db.prepare('SELECT * FROM entities WHERE id = ?').get('review-sheet');
    const locked = db.prepare('SELECT * FROM entities WHERE id = ?').get('locked-sheet');
    workflow.stageSheetProposals({
      workspaceId: WORKSPACE, entity: review,
      proposedData: { description: { value: 'After' } }, proposedLinks: [], evidenceEntries: [], runId: 'run-one',
    });
    workflow.stageSheetProposals({
      workspaceId: WORKSPACE, entity: locked,
      proposedData: { description: { value: 'After' } }, proposedLinks: [], evidenceEntries: [], runId: 'run-one',
    });
    const updatedReview = db.prepare('SELECT data FROM entities WHERE id = ?').get('review-sheet');
    const updatedLocked = db.prepare('SELECT data FROM entities WHERE id = ?').get('locked-sheet');
    expect(JSON.parse(updatedReview.data).description).toBe('After');
    expect(JSON.parse(updatedReview.data)._enrichPending).toBeUndefined();
    expect(JSON.parse(updatedLocked.data)._enrichPending).toEqual(pending);
  });

  test('drains entity-update narratives and remaining enrichment at finalization', () => {
    const pending = { data: { description: { value: 'Before' } } };
    db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES ('review-sheet', ?, 'Characters', 'Review', '[]', '', ?, 'confirmed', 1, 1)`)
      .run(WORKSPACE, JSON.stringify({ aiPolicy: 'review', _enrichPending: pending }));
    db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES ('locked-sheet', ?, 'Characters', 'Locked', '[]', '', ?, 'confirmed', 1, 1)`)
      .run(WORKSPACE, JSON.stringify({ aiPolicy: 'locked', _enrichPending: pending }));
    const narrative = new NarrativeStateSystem(db);
    const event: ExtractedNarrativeEvent = {
      type: 'custom', description: 'Worldbuild update suggestion.', excerpt: 'A sheet changed.',
      participantIds: ['elias'], confidence: 0.85,
      operations: [{
        type: 'knowledge', subjectId: 'elias',
        proposition: { subjectId: 'guild', predicate: 'sheet-update', object: 'The sheet changed.' },
        category: 'world-lore', acquisition: 'participant', confidence: 0.85,
      }],
    };
    narrative.createEvent({
      workspaceId: WORKSPACE, originId: 'entity-update:review-sheet:owner', interpreterId: 'system-model',
      originType: 'worldbuild-update', forceReview: true, updatePolicy: 'review',
      allowedEntityIds: new Set(['elias', 'guild', 'review-sheet', 'locked-sheet']), event,
    });
    new RoleplaySystem(db).saveSettings(WORKSPACE, { autoApplyAll: true });
    workflow.drainEnrichmentFinalization(WORKSPACE);
    const record = narrative.listEvents(WORKSPACE).find(item => item.proposal.evidence[0]?.originId === 'entity-update:review-sheet:owner');
    expect(record?.status).toBe('approved');
    expect(JSON.parse(db.prepare('SELECT data FROM entities WHERE id = ?').get('review-sheet').data)._enrichPending).toBeUndefined();
    expect(JSON.parse(db.prepare('SELECT data FROM entities WHERE id = ?').get('locked-sheet').data)._enrichPending).toEqual(pending);
  });
});
