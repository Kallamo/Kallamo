import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runDatabaseMigrations } from '../../src/main/database/migrations.js';
import { NarrativeEntitySystem } from '../../src/main/features/narrative/narrative-entities';
import { NarrativeContextManifestRepository } from '../../src/main/features/narrative/context-manifest';
import { DEFAULT_ENTITY_CREATION_POLICY } from '../../src/shared/entity-creation-policy';
import { openTestDatabase } from '../sqlite-test-database';

describe('Narrative entity identity', () => {
  let directory: string;
  let db: Database.Database;
  let system: NarrativeEntitySystem;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'kallamo-narrative-entities-'));
    db = openTestDatabase(join(directory, 'identity.db'));
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE entities (
        id TEXT PRIMARY KEY, workspaceId TEXT, type TEXT, canonicalName TEXT,
        aliases TEXT, lore TEXT, loreDocumentId TEXT, data TEXT, status TEXT,
        createdAt INTEGER, last_modified INTEGER
      );
      CREATE TABLE entity_links (
        id TEXT PRIMARY KEY, workspaceId TEXT, fromId TEXT, relType TEXT,
        toId TEXT, label TEXT, metadata_json TEXT, createdAt INTEGER
      );
    `);
    runDatabaseMigrations(db);
    system = new NarrativeEntitySystem(db);
  });

  afterEach(() => {
    db?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  test('creates an unequivocal character once with sparse enrichment metadata', () => {
    const proposal = entityProposal({ referenceId: 'new:selka', name: 'Selka' });
    const first = system.resolveOrPropose('workspace-one', 'message-one', proposal);
    const repeated = system.resolveOrPropose('workspace-one', 'message-one', proposal);

    expect(first.status).toBe('applied');
    expect(repeated.entityId).toBe(first.entityId);
    const entity = db.prepare('SELECT * FROM entities WHERE id = ?').get(first.entityId) as Record<string, unknown>;
    expect(entity).toMatchObject({ canonicalName: 'Selka', type: 'Characters', status: 'confirmed', lore: '' });
    expect(JSON.parse(String(entity.data))).toMatchObject({ needsEnrichment: true, narrativeOrigin: { originId: 'message-one' } });
  });

  test('reuses an existing alias instead of creating a duplicate identity', () => {
    db.prepare(`
      INSERT INTO entities VALUES ('selka', 'workspace-one', 'Characters', 'Selka Venn', '["Selka"]', '', NULL, '{}', 'confirmed', 1, 1)
    `).run();
    const change = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({ referenceId: 'new:selka', name: 'Sélka' }));

    expect(change).toMatchObject({ entityId: 'selka', status: 'applied' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM entities').get()).toEqual({ count: 1 });
    system.markOrigin('workspace-one', 'message-one', 'deleted');
    expect(db.prepare("SELECT status FROM entities WHERE id = 'selka'").get()).toEqual({ status: 'confirmed' });
  });

  test('keeps locations and conflicts reviewable', () => {
    const location = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({
      referenceId: 'new:varos', name: 'Varos', type: 'Locations'
    }));
    const conflict = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({
      referenceId: 'new:false-king', name: 'The Returned King', decision: 'conflicting'
    }));

    expect(location.status).toBe('pending');
    expect(conflict.status).toBe('conflicting');
    expect(system.resolveChange('workspace-one', location.id, 'approved')).toMatchObject({ status: 'applied', entityId: expect.any(String) });
  });

  test('keeps a visually described anonymous character sparse until explicitly registered', () => {
    const change = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({
      referenceId: 'new:scarred-sentinel',
      name: 'Scarred Sentinel',
      description: 'An unnamed sentinel with a facial scar stands nearest the door.',
      identityEstablished: false
    }));

    expect(change).toMatchObject({ status: 'pending', entityId: null, createdEntity: false });
    expect(db.prepare('SELECT COUNT(*) AS count FROM entities').get()).toEqual({ count: 0 });

    const registered = system.resolveChange('workspace-one', change.id, 'approved');
    expect(registered).toMatchObject({ status: 'applied', entityId: expect.any(String), createdEntity: true });
    expect(db.prepare('SELECT canonicalName FROM entities WHERE id = ?').get(registered.entityId))
      .toEqual({ canonicalName: 'Scarred Sentinel' });
  });

  test('hides an automatically created identity when its source response is deleted', () => {
    const change = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({ referenceId: 'new:selka', name: 'Selka' }));
    system.markOrigin('workspace-one', 'message-one', 'deleted');

    expect(db.prepare('SELECT status FROM entities WHERE id = ?').get(change.entityId)).toEqual({ status: 'proposed' });
    expect(db.prepare('SELECT status FROM narrative_origin_lifecycle WHERE origin_id = ?').get('message-one')).toEqual({ status: 'deleted' });
  });

  test('restores the latest turn snapshot before invalidating a regenerated response', () => {
    db.prepare(`
      INSERT INTO entities VALUES ('selka', 'workspace-one', 'Characters', 'Selka', '[]', '', NULL, '{}', 'confirmed', 1, 1)
    `).run();
    db.prepare(`
      INSERT INTO roleplay_resource_definitions
        (workspace_id, definition_id, resource_key, name, description, color, minimum, maximum,
         starts_full, unit, applies_to_json, update_policy, position, enabled, updated_at)
      VALUES ('workspace-one', 'health', 'health', 'Health', '', '#ffffff', 0, 100, 1, '', '["Characters"]', 'automatic', 0, 1, 1)
    `).run();
    db.prepare(`INSERT INTO roleplay_resource_values (workspace_id, definition_id, target_type, target_id, current_value, adjustment, base_value, growth_value, version, updated_at) VALUES ('workspace-one', 'health', 'entity', 'selka', 100, 0, NULL, NULL, 1, 1)`).run();
    db.prepare(`
      INSERT INTO narrative_state_jobs
        (workspace_id, origin_id, status, deep_analysis, input_tokens, output_tokens, created_at, updated_at)
      VALUES ('workspace-one', 'message-one', 'processing', 0, 0, 0, 1, 1)
    `).run();
    system.markOrigin('workspace-one', 'message-one', 'active');
    const manifests = new NarrativeContextManifestRepository(db);
    manifests.save({
      requestId: 'request-one', workspaceId: 'workspace-one', sequence: 1,
      subjectIds: ['selka'], targetIds: [], assessments: [], deepenedPairs: []
    });
    manifests.attachOrigin('workspace-one', 'request-one', 'message-one');
    system.captureTurnSnapshot('workspace-one', 'message-one');
    db.prepare("UPDATE roleplay_resource_values SET current_value = 35 WHERE workspace_id = 'workspace-one'").run();
    db.prepare("UPDATE narrative_state_jobs SET status = 'completed', updated_at = 2 WHERE origin_id = 'message-one'").run();

    expect(system.invalidateOrigin('workspace-one', 'message-one', 'deleted')).toEqual({ restored: true });
    expect(db.prepare('SELECT current_value AS value FROM roleplay_resource_values').get()).toEqual({ value: 100 });
    expect(manifests.getByOrigin('workspace-one', 'message-one')?.status).toBe('invalidated');
  });

  test('refuses to invalidate a middle turn before its later narrative turns', () => {
    for (const [originId, timestamp] of [['message-one', 1], ['message-two', 2]] as const) {
      db.prepare(`
        INSERT INTO narrative_state_jobs
          (workspace_id, origin_id, status, deep_analysis, input_tokens, output_tokens, created_at, updated_at)
        VALUES ('workspace-one', ?, 'completed', 0, 0, 0, ?, ?)
      `).run(originId, timestamp, timestamp);
      system.markOrigin('workspace-one', originId, 'active');
      system.captureTurnSnapshot('workspace-one', originId);
    }

    expect(() => system.invalidateOrigin('workspace-one', 'message-one', 'deleted'))
      .toThrow('later turns have been reverted');
    expect(db.prepare('SELECT status FROM narrative_origin_lifecycle WHERE origin_id = ?').get('message-one'))
      .toEqual({ status: 'active' });
  });

  describe('a place the story introduces', () => {
    beforeEach(() => {
      const insert = db.prepare(`INSERT INTO entities VALUES (?, 'workspace-one', 'Locations', ?, '[]', '', NULL, ?, 'confirmed', 1, 1)`);
      insert.run('norvania', 'Norvania', JSON.stringify({ size: 'region' }));
      insert.run('porto', 'Porto Velho', JSON.stringify({ size: 'area' }));
      insert.run('tavern', 'Crow Tavern', JSON.stringify({ size: 'place' }));
      const link = db.prepare(`INSERT INTO entity_links VALUES (?, 'workspace-one', ?, 'inside', ?, NULL, '{}', 1)`);
      link.run('l1', 'porto', 'norvania');
      link.run('l2', 'tavern', 'porto');
    });

    const place = (overrides: Record<string, unknown>) => entityProposal({
      referenceId: 'new:place', name: 'Back Room', type: 'Locations', ...overrides
    } as never);
    const insideOf = (entityId: string | null) => (db.prepare(`
      SELECT toId FROM entity_links WHERE fromId = ? AND relType = 'inside'
    `).get(entityId) as { toId: string } | undefined)?.toId;

    test('stays reviewable under a review policy and is filed inside the scene when it is a spot', () => {
      const change = system.resolveOrPropose('workspace-one', 'message-one', place({ size: 'Spot' }), { sceneLocationId: 'tavern', policy: { ...DEFAULT_ENTITY_CREATION_POLICY, spots: 'review' } });

      expect(change.status).toBe('pending');
      expect(change.proposal).toMatchObject({ size: 'spot', insideId: 'tavern' });
      const applied = system.resolveChange('workspace-one', change.id, 'approved');
      const data = JSON.parse(String((db.prepare('SELECT data FROM entities WHERE id = ?').get(applied.entityId) as { data: string }).data));
      expect(data.size).toBe('spot');
      expect(insideOf(applied.entityId)).toBe('tavern');
    });

    test('lands in the first container larger than itself, not inside the tavern', () => {
      const city = system.resolveOrPropose('workspace-one', 'message-one', place({ referenceId: 'new:city', name: 'Aurel', size: 'area' }), { sceneLocationId: 'tavern' });
      const inn = system.resolveOrPropose('workspace-one', 'message-one', place({ referenceId: 'new:inn', name: 'Gull Inn', size: 'place' }), { sceneLocationId: 'tavern' });

      expect(city.proposal.insideId).toBe('norvania');
      expect(inn.proposal.insideId).toBe('porto');
    });

    test('falls back to the scene location when the size is unknown, and ignores a container from the model', () => {
      const change = system.resolveOrPropose('workspace-one', 'message-one', place({ size: 'huge', insideId: 'norvania' }), { sceneLocationId: 'tavern' });

      expect(change.proposal.size).toBeUndefined();
      expect(change.proposal.insideId).toBe('tavern');
    });

    test('is created on its own inside the scene when it is a spot', () => {
      const change = system.resolveOrPropose('workspace-one', 'message-one', place({ size: 'spot' }), { sceneLocationId: 'tavern' });

      expect(change.status).toBe('applied');
      expect(insideOf(change.entityId)).toBe('tavern');
    });

    test('waits for review when a place has nowhere to be filed', () => {
      const change = system.resolveOrPropose('workspace-one', 'message-one', place({ size: 'place' }));

      expect(change.status).toBe('pending');
      expect(statusOf(change.entityId)).toBe('proposed');
    });
  });

  describe('the creation policy', () => {
    const item = (overrides: Record<string, unknown>) => entityProposal({
      referenceId: 'new:lantern', name: 'Storm Lantern', type: 'Items', itemNature: 'unique', ...overrides
    } as never);

    test('creates a named item on its own and leaves an ordinary one out', () => {
      const named = system.resolveOrPropose('workspace-one', 'message-one', item({}));
      const ordinary = system.resolveOrPropose('workspace-one', 'message-one', item({ referenceId: 'new:rope', name: 'rope', itemNature: 'type', identityEstablished: false }));

      expect(named.status).toBe('applied');
      expect(statusOf(named.entityId)).toBe('confirmed');
      expect(ordinary).toMatchObject({ status: 'rejected', entityId: null });
    });

    test('a new faction waits for review by default, and is created on its own when allowed', () => {
      const faction = (overrides: Record<string, unknown> = {}) => entityProposal({ referenceId: 'new:ravens', name: 'The Ravens', type: 'Factions', ...overrides } as never);
      const pending = system.resolveOrPropose('workspace-one', 'message-one', faction());
      const allowed = system.resolveOrPropose('workspace-one', 'message-two', faction({ referenceId: 'new:wardens', name: 'The Wardens' }), { policy: { ...DEFAULT_ENTITY_CREATION_POLICY, factions: 'auto' } });

      expect(pending).toMatchObject({ status: 'pending', createdEntity: true });
      expect(statusOf(pending.entityId)).toBe('proposed');
      expect(allowed.status).toBe('applied');
      expect(statusOf(allowed.entityId)).toBe('confirmed');
    });

    test('a kind in review enters the story at once as provisional, and approval confirms it', () => {
      const policy = { ...DEFAULT_ENTITY_CREATION_POLICY, named: 'review' as const };
      const change = system.resolveOrPropose('workspace-one', 'message-one', item({}), { policy });

      expect(change).toMatchObject({ status: 'pending', createdEntity: true });
      expect(statusOf(change.entityId)).toBe('proposed');
      system.markOrigin('workspace-one', 'message-one', 'active');
      expect(statusOf(change.entityId)).toBe('proposed');

      expect(system.resolveChange('workspace-one', change.id, 'approved')).toMatchObject({ status: 'applied', entityId: change.entityId });
      expect(statusOf(change.entityId)).toBe('confirmed');
    });

    test('rejecting a provisional entity removes it', () => {
      const policy = { ...DEFAULT_ENTITY_CREATION_POLICY, named: 'review' as const };
      const change = system.resolveOrPropose('workspace-one', 'message-one', item({}), { policy });

      expect(system.resolveChange('workspace-one', change.id, 'rejected').status).toBe('rejected');
      expect(statusOf(change.entityId)).toBeUndefined();
    });

    test('a doubt about one thing or a kind waits for the user, whose choice is kept', () => {
      const change = system.resolveOrPropose('workspace-one', 'message-one', item({ itemNature: 'type' }));

      expect(change.status).toBe('pending');
      expect(change.proposal.classificationDoubt).toBe(true);
      const applied = system.resolveChange('workspace-one', change.id, 'approved', { itemNature: 'unique' });
      expect(applied.proposal).toMatchObject({ itemNature: 'unique', classificationDoubt: false });
      expect(JSON.parse(String((db.prepare('SELECT data FROM entities WHERE id = ?').get(applied.entityId) as { data: string }).data)).itemNature).toBe('unique');
    });

    test('a creature joins its species, and a new species stays a group', () => {
      db.prepare(`INSERT INTO entities VALUES ('wolves', 'workspace-one', 'Creatures', 'Grey wolves', '[]', '', NULL, '{"scope":"group"}', 'confirmed', 1, 1)`).run();
      const wolf = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({ referenceId: 'new:ash', name: 'Ash', type: 'Creatures', scope: 'individual', groupId: 'wolves' } as never));
      const species = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({ referenceId: 'new:drakes', name: 'Salt drakes', type: 'Creatures', scope: 'group', scenePresence: 'absent' } as never));

      expect(wolf.status).toBe('applied');
      expect(db.prepare("SELECT toId FROM entity_links WHERE fromId = ? AND relType = 'is_race'").get(wolf.entityId)).toEqual({ toId: 'wolves' });
      expect(species.status).toBe('pending');
      expect(JSON.parse(String((db.prepare('SELECT data FROM entities WHERE id = ?').get(species.entityId) as { data: string }).data)).scope).toBe('group');
    });

    test('a group or an item reference the model invents is dropped', () => {
      const change = system.resolveOrPropose('workspace-one', 'message-one', item({ derivedFromId: 'nothing', groupId: 'nobody' }));

      expect(change.proposal).not.toHaveProperty('derivedFromId');
      expect(change.proposal).not.toHaveProperty('groupId');
    });
  });

  function statusOf(entityId: string | null) {
    return (db.prepare('SELECT status FROM entities WHERE id = ?').get(entityId) as { status: string } | undefined)?.status;
  }

  describe('a name that may be someone already known', () => {
    const insert = (id: string, name: string, status = 'confirmed', type = 'Characters') => db.prepare(`
      INSERT INTO entities VALUES (?, 'workspace-one', ?, ?, '[]', '', NULL, '{}', ?, 1, 1)
    `).run(id, type, name, status);
    const count = () => (db.prepare('SELECT COUNT(*) AS count FROM entities').get() as { count: number }).count;

    test('a short name inside one known name waits for the user instead of becoming a second sheet', () => {
      insert('selka', 'Selka Venn');
      const change = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({ referenceId: 'new:selka', name: 'Selka' }));

      expect(change).toMatchObject({ status: 'pending', entityId: null, createdEntity: false });
      expect(change.proposal.reason).toContain('Selka Venn');
      expect(count()).toBe(1);
    });

    test('the same name waiting for review in Worldbuild is not created again', () => {
      insert('selka', 'Selka Venn', 'proposed');
      const change = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({ referenceId: 'new:selka', name: 'Selka Venn' }));

      expect(change).toMatchObject({ status: 'pending', entityId: null });
      expect(count()).toBe(1);
    });

    test('a name inside a known name of another kind is created as usual', () => {
      insert('manor', 'Venn Manor', 'confirmed', 'Locations');
      const change = system.resolveOrPropose('workspace-one', 'message-one', entityProposal({ referenceId: 'new:venn', name: 'Venn' }));

      expect(change).toMatchObject({ status: 'applied', createdEntity: true });
    });

    test('the name of a provisional entity in the story links to it, and goes with it when it is rejected', () => {
      const policy = { ...DEFAULT_ENTITY_CREATION_POLICY, named: 'review' as const };
      const lantern = (referenceId: string) => entityProposal({ referenceId, name: 'Storm Lantern', type: 'Items', itemNature: 'unique' } as never);
      const first = system.resolveOrPropose('workspace-one', 'message-one', lantern('new:lantern'), { policy });
      const again = system.resolveOrPropose('workspace-one', 'message-two', lantern('new:lantern-again'), { policy });

      expect(again).toMatchObject({ status: 'applied', entityId: first.entityId, createdEntity: false });
      expect(count()).toBe(1);
      system.resolveChange('workspace-one', first.id, 'rejected');
      expect(system.listChanges('workspace-one').find(change => change.id === again.id)?.status).toBe('rejected');
    });

    test('someone unnamed revealed as a known person becomes a merge to approve, never a rename', () => {
      insert('selka', 'Selka Venn');
      insert('hooded', 'The hooded stranger');
      const change = system.resolveIdentityUpdate('workspace-one', 'message-one', {
        referenceId: 'id:hooded', entityId: 'hooded', canonicalName: 'Selka Venn', excerpt: 'It was Selka all along.', confidence: 0.98, identityEstablished: true
      }, 'automatic')!;

      expect(change).toMatchObject({ status: 'pending', entityId: 'hooded' });
      expect(change.identityUpdate?.mergeIntoId).toBe('selka');
      expect(db.prepare("SELECT canonicalName FROM entities WHERE id = 'hooded'").get()).toEqual({ canonicalName: 'The hooded stranger' });
      expect(() => system.resolveChange('workspace-one', change.id, 'approved')).toThrow();

      db.prepare("DELETE FROM entities WHERE id = 'hooded'").run();
      expect(system.resolveChange('workspace-one', change.id, 'approved')).toMatchObject({ status: 'applied', entityId: 'selka' });
    });
  });

  function entityProposal(overrides: Partial<Parameters<NarrativeEntitySystem['resolveOrPropose']>[2]> = {}) {
    return {
      referenceId: 'new:actor',
      name: 'New Actor',
      type: 'Characters' as const,
      aliases: [],
      description: 'A new actor enters the scene.',
      excerpt: 'A new actor enters.',
      confidence: 0.98,
      decision: 'new' as const,
      identityEstablished: true,
      ...overrides
    };
  }
});
