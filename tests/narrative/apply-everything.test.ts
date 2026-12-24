import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openFullSchemaDatabase, type FullSchemaDatabase } from '../database/full-schema-harness';
import { DEFAULT_ENTITY_CREATION_POLICY } from '../../src/shared/entity-creation-policy';
import { RoleplaySystem } from '../../src/main/features/narrative/roleplay-system';
import { NarrativeStateSystem, type ExtractedNarrativeEvent } from '../../src/main/features/narrative/narrative-state';
import { RoleplayProgression } from '../../src/main/features/narrative/roleplay-progression';
import { RoleplaySkills } from '../../src/main/features/narrative/roleplay-skills';
import { RoleplayConditions } from '../../src/main/features/narrative/roleplay-conditions';
import { NarrativeEntitySystem, type NarrativeEntityProposal } from '../../src/main/features/narrative/narrative-entities';
import { drainApplyEverything } from '../../src/main/features/narrative/apply-everything';

const require = createRequire(import.meta.url);
const { MIGRATIONS, runDatabaseMigrations } = require('../../src/main/database/migrations.js');

const WORKSPACE = 'apply-everything-workspace';

describe('Apply Everything persistence', () => {
  let harness: FullSchemaDatabase;
  let db: any;

  beforeEach(() => {
    harness = openFullSchemaDatabase();
    db = harness.db;
  });

  afterEach(() => harness.close());

  test('Apply Everything persists independently of stored policies', () => {
    const roleplay = new RoleplaySystem(db);
    roleplay.saveSettings(WORKSPACE, {
      defaultUpdatePolicy: 'manual',
      entityCreation: { ...DEFAULT_ENTITY_CREATION_POLICY, factions: 'off' },
    });
    const saved = roleplay.saveSettings(WORKSPACE, { autoApplyAll: true });
    expect(saved).toMatchObject({
      autoApplyAll: true,
      defaultUpdatePolicy: 'manual',
      entityCreation: expect.objectContaining({ factions: 'off' }),
    });
    expect(roleplay.getSettings(WORKSPACE).autoApplyAll).toBe(true);
    expect(db.prepare("SELECT auto_apply_all FROM roleplay_workspace_settings WHERE workspace_id = ?").get(WORKSPACE))
      .toEqual({ auto_apply_all: 1 });
  });

  test('the migration defaults the flag off and restricts it to zero or one', () => {
    harness.close();
    harness = openFullSchemaDatabase({ stopBefore: 'roleplay_apply_everything_v1' });
    db = harness.db;
    runDatabaseMigrations(db, MIGRATIONS);

    db.prepare('INSERT INTO roleplay_workspace_settings (workspace_id, updated_at) VALUES (?, ?)')
      .run(WORKSPACE, 1);
    expect(db.prepare('SELECT auto_apply_all FROM roleplay_workspace_settings WHERE workspace_id = ?').get(WORKSPACE))
      .toEqual({ auto_apply_all: 0 });
    expect(() => db.prepare('UPDATE roleplay_workspace_settings SET auto_apply_all = 2 WHERE workspace_id = ?')
      .run(WORKSPACE)).toThrow();
    expect(() => db.prepare('UPDATE roleplay_workspace_settings SET auto_apply_all = -1 WHERE workspace_id = ?')
      .run(WORKSPACE)).toThrow();
  });
});

describe('Apply Everything narrative gates', () => {
  let harness: FullSchemaDatabase;
  let db: any;
  let system: NarrativeStateSystem;
  const allowed = new Set(['elias', 'tess', 'guild']);

  beforeEach(() => {
    harness = openFullSchemaDatabase();
    db = harness.db;
    const insert = db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES (?, ?, ?, ?, '[]', '', '{}', 'confirmed', 1, 1)`);
    insert.run('elias', WORKSPACE, 'Characters', 'Elias');
    insert.run('tess', WORKSPACE, 'Characters', 'Tess');
    insert.run('guild', WORKSPACE, 'Factions', 'Guild');
    system = new NarrativeStateSystem(db);
  });

  afterEach(() => harness.close());

  const input = (originId: string, event: ExtractedNarrativeEvent) => ({
    workspaceId: WORKSPACE, originId, interpreterId: 'system-model', event, allowedEntityIds: allowed,
  });

  const secretEvent = (confidence = 0.2, predicate = 'forged-ledger', object = 'The guild ledger is forged.'): ExtractedNarrativeEvent => ({
    type: 'revelation', description: 'A secret is revealed.', excerpt: 'A secret is revealed.',
    participantIds: ['elias'], confidence: 0.42,
    operations: [{
      type: 'knowledge', subjectId: 'elias',
      proposition: { subjectId: 'guild', predicate, object },
      category: 'secret', acquisition: 'participant', confidence, authored: true,
    }],
  });

  test('applies every review gate only for model provenance', () => {
    const applied = system.createEvent({
      ...input('apply-all-model', secretEvent()), updatePolicy: 'manual', autoApplyAll: true, forceReview: true,
    });
    expect(applied.decision).toBe('automatic');
    expect(applied.record?.status).toBe('approved');

    const user = system.createEvent({
      ...input('apply-all-user', secretEvent(0.98, 'user-forged-ledger', 'The user ledger is forged.')), updatePolicy: 'manual', autoApplyAll: true,
      provenanceInterpreter: 'user',
    });
    expect(user.record?.status).toBe('proposed');
  });

  test('applies forced Worldbuild updates and preserves Automatic below the threshold', () => {
    const worldbuild = system.createEvent({
      ...input('apply-all-worldbuild', secretEvent()), originType: 'worldbuild-update',
      forceReview: true, autoApplyAll: true,
    });
    expect(worldbuild.decision).toBe('automatic');
    expect(worldbuild.record?.status).toBe('approved');

    const event: ExtractedNarrativeEvent = {
      type: 'discovery', description: 'The guild charter is read.', excerpt: 'The charter is read.',
      participantIds: ['elias'], confidence: 0.89,
      operations: [{
        type: 'knowledge', subjectId: 'elias',
        proposition: { subjectId: 'guild', predicate: 'charter-terms', object: 'The charter binds every member.' },
        category: 'world-lore', acquisition: 'participant', confidence: 0.98,
      }],
    };
    const automatic = system.createEvent({
      ...input('automatic-threshold', event), updatePolicy: 'automatic', autoApplyAll: false,
    });
    expect(automatic.decision).toBe('review');
    expect(automatic.record?.status).toBe('proposed');

    const applyAll = system.createEvent({
      ...input('apply-all-threshold', event), updatePolicy: 'automatic', autoApplyAll: true,
    });
    expect(applyAll.decision).toBe('automatic');
    expect(applyAll.record?.status).toBe('approved');
  });
});

describe('Apply Everything mechanics', () => {
  let harness: FullSchemaDatabase;
  let db: any;
  let roleplay: RoleplaySystem;

  beforeEach(() => {
    harness = openFullSchemaDatabase();
    db = harness.db;
    const insert = db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES (?, ?, ?, ?, '[]', '', ?, 'confirmed', 1, 1)`);
    const entity = (id: string, type: string, name: string, data = '{}') => insert.run(id, WORKSPACE, type, name, data);
    entity('elias', 'Characters', 'Elias');
    entity('tess', 'Characters', 'Tess');
    entity('human', 'Races', 'Human');
    entity('gate', 'Locations', 'Northern Gate');
    entity('sword', 'Items', 'Iron Sword', JSON.stringify({ itemNature: 'unique', itemType: 'Weapon' }));
    entity('potion', 'Items', 'Healing Potion', JSON.stringify({ itemNature: 'type', itemType: 'Consumable' }));
    entity('wolf-one', 'Creatures', 'Ash Wolf', JSON.stringify({ scope: 'individual' }));
    entity('wolves', 'Creatures', 'Ash Wolves', JSON.stringify({ scope: 'group' }));
    db.prepare(`INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, createdAt)
      VALUES ('race-elias', ?, 'elias', 'is_race', 'human', 1)`).run(WORKSPACE);
    roleplay = new RoleplaySystem(db);
    roleplay.saveSettings(WORKSPACE, {
      playerEntityId: 'elias', locationEntityId: 'gate', defaultUpdatePolicy: 'manual', autoApplyAll: true,
    });
  });

  afterEach(() => harness.close());

  test('overrides Manual policy for resources, inventory, and scene without lifting maximum limits', () => {
    const health = roleplay.saveDefinition(WORKSPACE, {
      name: 'Health', key: 'health', color: '#dc2626', minimum: 0, maximum: 100,
      appliesTo: ['Characters'], updatePolicy: 'manual', aiChangesMaximum: true,
    });
    roleplay.setTargetValue(WORKSPACE, health.id, 'entity', 'elias', { current: 100 });
    expect(roleplay.proposeChange({
      id: 'resource-apply-all', workspaceId: WORKSPACE, definitionId: health.id, entityId: 'elias',
      delta: -20, maximumDelta: 5, source: 'ai', provenanceId: 'turn-resource',
    }).status).toBe('applied');
    expect(roleplay.listEntityResources(WORKSPACE, 'elias')[0]).toMatchObject({ current: 80, maximum: 105 });

    roleplay.saveDefinition(WORKSPACE, { ...health, aiChangesMaximum: false });
    expect(() => roleplay.proposeChange({
      id: 'maximum-forbidden', workspaceId: WORKSPACE, definitionId: health.id, entityId: 'elias',
      delta: 0, maximumDelta: 5, source: 'ai', provenanceId: 'turn-maximum',
    })).toThrow('cannot change this maximum');

    db.prepare(`INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, metadata_json, createdAt)
      VALUES ('potion-elias', ?, 'potion', 'carried_by', 'elias', '{"quantity":2}', 1)`).run(WORKSPACE);
    expect(roleplay.proposeInventoryChange({
      id: 'inventory-apply-all', workspaceId: WORKSPACE, source: 'ai', provenanceId: 'turn-inventory',
      patch: { itemId: 'potion', fromHolderId: 'elias', toHolderId: 'tess', quantity: 1 },
    }).status).toBe('applied');
    expect(roleplay.listInventory(WORKSPACE, 'tess')).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId: 'potion', quantity: 1 }),
    ]));

    expect(roleplay.proposeSceneChange({
      id: 'scene-apply-all', workspaceId: WORKSPACE, source: 'ai', provenanceId: 'turn-scene',
      patch: { locationId: 'gate', participantIds: ['elias', 'tess'] },
    }).status).toBe('applied');
    expect(roleplay.getScene(WORKSPACE)?.participantIds).toEqual(['elias', 'tess']);
  });

  test('keeps progression mode and direction switches authoritative', () => {
    const progression = new RoleplayProgression(db);
    const current = progression.getSettings(WORKSPACE);
    progression.saveSettings(WORKSPACE, {
      mode: 'levels',
      config: {
        ...current.config, policy: 'manual',
        xp: { ...current.config.xp, aiOnlyAdds: true },
        attributes: { ...current.config.attributes, aiRaises: false, aiLowers: false },
      },
    });
    progression.setMembers(WORKSPACE, [{ targetType: 'everyone', targetId: '' }]);
    const trait = progression.listTraits(WORKSPACE)[0]!;
    const input = { workspaceId: WORKSPACE, entityId: 'elias', source: 'ai' as const, provenanceId: 'turn-progress' };
    expect(progression.proposeChange({ ...input, id: 'xp-add', kind: 'xp', delta: 100 })?.status).toBe('applied');
    expect(progression.proposeChange({ ...input, id: 'xp-drop', kind: 'xp', delta: -100 })).toBeNull();
    expect(progression.proposeChange({ ...input, id: 'attribute-raise', kind: 'attribute', traitId: trait.id, delta: 1 })).toBeNull();
    expect(progression.proposeChange({ ...input, id: 'attribute-lower', kind: 'attribute', traitId: trait.id, delta: -1 })).toBeNull();
    progression.saveSettings(WORKSPACE, { mode: 'off' });
    expect(progression.proposeChange({ ...input, id: 'xp-off', kind: 'xp', delta: 100 })).toBeNull();
  });

  test('keeps skill enablement, assignment, rank, and creation switches authoritative', () => {
    const skills = new RoleplaySkills(db);
    const current = skills.getSettings(WORKSPACE);
    skills.saveSettings(WORKSPACE, {
      enabled: true,
      config: { ...current.config, policy: 'manual', aiAssigns: true, aiRaises: false, aiLowers: false, aiCreates: false },
    });
    skills.setMembers(WORKSPACE, [{ targetType: 'everyone', targetId: '' }]);
    const skill = skills.saveSkill(WORKSPACE, { name: 'Arcana', key: 'arcana', status: 'confirmed' });
    const input = { workspaceId: WORKSPACE, entityId: 'elias', source: 'ai' as const, provenanceId: 'turn-skills' };
    expect(skills.proposeChange({ ...input, id: 'skill-assign', kind: 'assign', skillKey: 'arcana', rank: 0 })?.status).toBe('applied');
    skills.setEntitySkill(WORKSPACE, 'elias', skill.id, null);
    skills.saveSettings(WORKSPACE, { config: { ...skills.getSettings(WORKSPACE).config, aiAssigns: false } });
    expect(skills.proposeChange({ ...input, id: 'skill-assign-disabled', kind: 'assign', skillKey: 'arcana', rank: 0 })).toBeNull();
    skills.setEntitySkill(WORKSPACE, 'elias', skill.id, 0);
    expect(skills.proposeChange({ ...input, id: 'skill-raise', kind: 'rank', skillKey: 'arcana', direction: 1 })).toBeNull();
    expect(skills.proposeChange({ ...input, id: 'skill-lower', kind: 'rank', skillKey: 'arcana', direction: -1 })).toBeNull();
    expect(skills.proposeChange({ ...input, id: 'skill-create', kind: 'create', name: 'New Skill', rank: 0 })).toBeNull();
    skills.saveSettings(WORKSPACE, { enabled: false });
    expect(skills.proposeChange({ ...input, id: 'skill-disabled', kind: 'assign', skillKey: 'arcana', rank: 0 })).toBeNull();
  });

  test('keeps condition enablement and creation switches authoritative', () => {
    const conditions = new RoleplayConditions(db);
    conditions.saveSettings(WORKSPACE, { enabled: true, updatePolicy: 'manual', aiCreates: false });
    const bleeding = conditions.saveDefinition(WORKSPACE, {
      name: 'Bleeding', key: 'bleeding', color: '#a855f7', description: 'Loses health.', status: 'confirmed',
    });
    const input = { workspaceId: WORKSPACE, entityId: 'elias', source: 'ai' as const, provenanceId: 'turn-conditions' };
    expect(conditions.proposeChange({
      ...input, id: 'condition-start', condition: 'bleeding', kind: 'start',
    })?.status).toBe('applied');
    expect(conditions.listActive(WORKSPACE, ['elias'])).toEqual(expect.arrayContaining([
      expect.objectContaining({ conditionId: bleeding.id }),
    ]));
    expect(conditions.proposeChange({
      ...input, id: 'condition-create', condition: 'Curse', kind: 'start', create: { description: 'A curse.' },
    })).toBeNull();
    conditions.saveSettings(WORKSPACE, { enabled: false });
    expect(conditions.proposeChange({ ...input, id: 'condition-disabled', condition: 'bleeding', kind: 'end' })).toBeNull();
  });
});

describe('Apply Everything entities', () => {
  let harness: FullSchemaDatabase;
  let db: any;
  let system: NarrativeEntitySystem;

  beforeEach(() => {
    harness = openFullSchemaDatabase();
    db = harness.db;
    system = new NarrativeEntitySystem(db);
  });

  afterEach(() => harness.close());

  const insertEntity = (id: string, name: string, status = 'confirmed', type = 'Characters', data = '{}') => {
    db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, loreDocumentId, data, status, createdAt, last_modified)
      VALUES (?, ?, ?, ?, '[]', '', NULL, ?, ?, 1, 1)`)
      .run(id, WORKSPACE, type, name, data, status);
  };

  const proposal = (overrides: Partial<NarrativeEntityProposal> = {}): NarrativeEntityProposal => ({
    referenceId: 'new:selka', name: 'Selka Venn', type: 'Characters', decision: 'new',
    identityEstablished: true, confidence: 0.5, description: 'A known person.', excerpt: 'Selka.',
    ...overrides,
  });

  const insertChange = (changeId: string, entityId: string | null, value: NarrativeEntityProposal, status = 'pending') => {
    db.prepare(`INSERT INTO roleplay_entity_changes
      (workspace_id, change_id, entity_id, created_entity, payload_json, status, provenance_id, created_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, 'turn-entity', 1, NULL)`)
      .run(WORKSPACE, changeId, entityId, entityId ? 1 : 0, JSON.stringify(value), status);
  };

  const countEntities = () => (db.prepare('SELECT COUNT(*) AS count FROM entities WHERE workspaceId = ?').get(WORKSPACE) as { count: number }).count;

  test('merges provisional duplicates onto the unique confirmed match', () => {
    const value = proposal();
    insertEntity('provisional-one', 'Selka Venn', 'proposed');
    insertEntity('provisional-two', 'Selka Venn', 'proposed');
    insertChange('change-one', 'provisional-one', value);
    insertChange('change-two', 'provisional-two', { ...value, referenceId: 'new:selka-again' });
    insertEntity('known', 'Selka Venn');
    const merge = (sourceId: string, targetId: string) => {
      expect(targetId).toBe('known');
      db.prepare('DELETE FROM entities WHERE id = ?').run(sourceId);
    };
    const first = system.applyEverythingChange(WORKSPACE, 'change-one', merge);
    const second = system.applyEverythingChange(WORKSPACE, 'change-two', merge);
    expect(first.merge).toEqual({ sourceId: 'provisional-one', targetId: 'known' });
    expect(second.merge).toEqual({ sourceId: 'provisional-two', targetId: 'known' });
    expect(second.change).toMatchObject({ status: 'applied', entityId: 'known' });
    expect(countEntities()).toBe(1);
  });

  test('rejects zero or multiple possible matches without creating duplicates', () => {
    insertEntity('selka-a', 'Selka Venn');
    insertEntity('selka-b', 'Selka Venn');
    insertChange('ambiguous', null, proposal({ name: 'Selka', decision: 'ambiguous' }));
    insertChange('zero', null, proposal({ referenceId: 'new:unknown', name: 'Unknown', decision: 'ambiguous' }));
    expect(system.applyEverythingChange(WORKSPACE, 'ambiguous', () => {}).change.status).toBe('rejected');
    expect(system.applyEverythingChange(WORKSPACE, 'zero', () => {}).change.status).toBe('rejected');
    expect(countEntities()).toBe(2);
  });

  test('rejects multiple revivable identities instead of choosing the first', () => {
    const value = proposal({ referenceId: 'new:revived' });
    for (const [id, originId] of [['old-a', 'old-one'], ['old-b', 'old-two']]) {
      insertEntity(id, 'Selka Venn', 'proposed');
      db.prepare(`INSERT INTO roleplay_entity_changes
        (workspace_id, change_id, entity_id, created_entity, payload_json, status, provenance_id, created_at, resolved_at)
        VALUES (?, ?, ?, 1, ?, 'applied', ?, 1, 1)`)
        .run(WORKSPACE, `change-${id}`, id, JSON.stringify(value), originId);
      db.prepare(`INSERT INTO narrative_origin_lifecycle (workspace_id, origin_id, status, updated_at)
        VALUES (?, ?, 'deleted', 1)`).run(WORKSPACE, originId);
    }
    insertChange('revive-ambiguous', null, value);
    expect(system.applyEverythingChange(WORKSPACE, 'revive-ambiguous', () => {}).change.status).toBe('rejected');
    expect(countEntities()).toBe(2);
  });

  test('rejects sparse and off proposals but applies an enabled alternate classification', () => {
    insertChange('sparse', null, proposal({ identityEstablished: false }));
    expect(system.applyEverythingChange(WORKSPACE, 'sparse', () => {}).change.status).toBe('rejected');
    expect(countEntities()).toBe(0);

    const roleplay = new RoleplaySystem(db);
    roleplay.saveSettings(WORKSPACE, { entityCreation: { ...DEFAULT_ENTITY_CREATION_POLICY, characters: 'off' } });
    insertChange('off', null, proposal({ referenceId: 'new:off' }));
    expect(system.applyEverythingChange(WORKSPACE, 'off', () => {}).change.status).toBe('rejected');

    roleplay.saveSettings(WORKSPACE, { entityCreation: { ...DEFAULT_ENTITY_CREATION_POLICY, ordinary: 'off', named: 'auto' } });
    insertChange('alternate', null, proposal({
      referenceId: 'new:lantern', name: 'Storm Lantern', type: 'Items', itemNature: 'type', classificationDoubt: true,
    }));
    const alternate = system.applyEverythingChange(WORKSPACE, 'alternate', () => {});
    expect(alternate.change).toMatchObject({ status: 'applied' });
    expect(alternate.change.proposal.itemNature).toBe('unique');
  });

  test('rejects homeless locations and merges identity updates safely', () => {
    const roleplay = new RoleplaySystem(db);
    roleplay.saveSettings(WORKSPACE, { entityCreation: { ...DEFAULT_ENTITY_CREATION_POLICY, places: 'auto' } });
    insertChange('homeless', null, proposal({ referenceId: 'new:place', name: 'Back Room', type: 'Locations', size: 'place' }));
    expect(system.applyEverythingChange(WORKSPACE, 'homeless', () => {}).change.status).toBe('rejected');
    insertChange('missing-container', null, proposal({ referenceId: 'new:missing-place', name: 'Missing Room', type: 'Locations', size: 'place', insideId: 'missing' }));
    expect(system.applyEverythingChange(WORKSPACE, 'missing-container', () => {}).change.status).toBe('rejected');
    expect(countEntities()).toBe(0);

    insertEntity('gate', 'Gate', 'confirmed', 'Locations');
    insertChange('valid-place', null, proposal({ referenceId: 'new:valid-place', name: 'Valid Room', type: 'Locations', size: 'place', insideId: 'gate' }));
    expect(system.applyEverythingChange(WORKSPACE, 'valid-place', () => {}).change.status).toBe('applied');
    expect(db.prepare("SELECT toId FROM entity_links WHERE fromId = ? AND relType = 'inside'").get((db.prepare("SELECT id FROM entities WHERE canonicalName = 'Valid Room'").get() as any).id))
      .toEqual({ toId: 'gate' });

    insertEntity('hooded', 'The hooded stranger');
    insertEntity('selka', 'Selka Venn');
    const identity = system.resolveIdentityUpdate(WORKSPACE, 'turn-identity', {
      referenceId: 'id:hooded', entityId: 'hooded', canonicalName: 'Selka Venn', excerpt: 'It was Selka.',
      confidence: 0.98, identityEstablished: true,
    }, 'review')!;
    const merged = system.applyEverythingChange(WORKSPACE, identity.id, (sourceId, targetId) => {
      expect(sourceId).toBe('hooded');
      expect(targetId).toBe('selka');
      db.prepare('DELETE FROM entities WHERE id = ?').run(sourceId);
    });
    expect(merged.merge).toEqual({ sourceId: 'hooded', targetId: 'selka' });
    expect(merged.change).toMatchObject({ status: 'applied', entityId: 'selka' });
  });
});

describe('Apply Everything drain', () => {
  let harness: FullSchemaDatabase;
  let db: any;
  let roleplay: RoleplaySystem;
  let narrative: NarrativeStateSystem;
  let entitiesStore: any;

  beforeEach(() => {
    harness = openFullSchemaDatabase();
    db = harness.db;
    const insert = db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES (?, ?, ?, ?, '[]', '', '{}', 'confirmed', 1, 1)`);
    insert.run('elias', WORKSPACE, 'Characters', 'Elias');
    insert.run('tess', WORKSPACE, 'Characters', 'Tess');
    insert.run('guild', WORKSPACE, 'Factions', 'Guild');
    roleplay = new RoleplaySystem(db);
    narrative = new NarrativeStateSystem(db);
    entitiesStore = {
      listEntities: ({ workspaceId }: { workspaceId: string }) => db.prepare('SELECT id, status, data FROM entities WHERE workspaceId = ?')
        .all(workspaceId).map((row: any) => ({ id: row.id, status: row.status, data: JSON.parse(row.data || '{}') })),
      mergeEntity: (sourceId: string) => db.prepare('DELETE FROM entities WHERE id = ?').run(sourceId),
      bulkAcceptEnrichUpdates: (workspaceId: string, ids: string[]) => {
        let accepted = 0;
        for (const id of ids) {
          const row = db.prepare('SELECT data FROM entities WHERE id = ? AND workspaceId = ?').get(id, workspaceId);
          if (!row) continue;
          const data = JSON.parse(row.data || '{}');
          delete data._enrichPending;
          db.prepare('UPDATE entities SET data = ? WHERE id = ?').run(JSON.stringify(data), id);
          accepted += 1;
        }
        return { accepted, fields: accepted, lore: 0, links: 0, chapters: 0, skipped: 0 };
      },
    };
  });

  afterEach(() => harness.close());

  const drain = (options: Record<string, unknown> = {}) => drainApplyEverything(db, WORKSPACE, { entitiesStore, ...options });

  const seedPendingResource = (id: string, provenanceId: string, source: 'ai' | 'manual' | 'time') => {
    const health = roleplay.saveDefinition(WORKSPACE, {
      name: `Health ${id}`, key: `health-${id}`, color: '#dc2626', minimum: 0, maximum: 100,
      appliesTo: ['Characters'], updatePolicy: 'review',
    });
    roleplay.setTargetValue(WORKSPACE, health.id, 'entity', 'elias', { current: 100 });
    roleplay.proposeChange({
      id, workspaceId: WORKSPACE, definitionId: health.id, entityId: 'elias', delta: -10,
      source, provenanceId,
    });
    db.prepare("UPDATE roleplay_resource_changes SET status = 'pending', resolved_at = NULL WHERE change_id = ?").run(id);
  };

  const seedNarrative = (originId: string, provenanceInterpreter: 'model' | 'user') => {
    const event: ExtractedNarrativeEvent = {
      type: 'discovery', description: `Guild lore ${originId}`, excerpt: 'The charter is read.',
      participantIds: ['elias'], confidence: 0.98,
      operations: [{
        type: 'knowledge', subjectId: 'elias',
        proposition: { subjectId: 'guild', predicate: `charter-${originId}`, object: `Charter ${originId}` },
        category: 'world-lore', acquisition: 'participant', confidence: 0.98,
      }],
    };
    return narrative.createEvent({
      workspaceId: WORKSPACE, originId, interpreterId: 'system-model', event,
      allowedEntityIds: new Set(['elias', 'tess', 'guild']), updatePolicy: 'review', provenanceInterpreter,
    });
  };

  test('drains active AI backlog once and skips inactive or non-AI rows', () => {
    seedPendingResource('active-resource', 'turn-active', 'ai');
    seedPendingResource('manual-resource', 'turn-manual', 'manual');
    seedPendingResource('time-resource', 'turn-time', 'time');
    seedPendingResource('superseded-resource', 'turn-superseded', 'ai');
    db.prepare(`INSERT INTO narrative_origin_lifecycle (workspace_id, origin_id, status, updated_at)
      VALUES (?, 'turn-superseded', 'superseded', 1)`).run(WORKSPACE);
    seedNarrative('turn-narrative', 'model');
    seedNarrative('turn-user', 'user');
    roleplay.saveSettings(WORKSPACE, { autoApplyAll: true });

    const first = drain({ backlog: true });
    expect(first.applied + first.rejected).toBeGreaterThan(0);
    expect(roleplay.listChanges(WORKSPACE).find(change => change.id === 'active-resource')?.status).toBe('applied');
    expect(roleplay.listChanges(WORKSPACE).find(change => change.id === 'manual-resource')?.status).toBe('pending');
    expect(roleplay.listChanges(WORKSPACE).find(change => change.id === 'time-resource')?.status).toBe('pending');
    expect(roleplay.listChanges(WORKSPACE).find(change => change.id === 'superseded-resource')?.status).toBe('pending');
    expect(narrative.listEvents(WORKSPACE).find(record => record.proposal.evidence[0]?.originId === 'turn-narrative')?.status).toBe('approved');
    expect(narrative.listEvents(WORKSPACE).find(record => record.proposal.evidence[0]?.originId === 'turn-user')?.status).toBe('proposed');

    const second = drain({ backlog: true });
    expect(second.applied).toBe(0);
    expect(second.rejected).toBe(0);
  });

  test('uses exact and entity-update prefix scopes', () => {
    seedPendingResource('exact-resource', 'turn-exact', 'ai');
    seedPendingResource('prefix-resource', 'entity-update:sheet:owner', 'ai');
    roleplay.saveSettings(WORKSPACE, { autoApplyAll: true });
    drain({ provenanceId: 'turn-exact' });
    expect(roleplay.listChanges(WORKSPACE).find(change => change.id === 'exact-resource')?.status).toBe('applied');
    expect(roleplay.listChanges(WORKSPACE).find(change => change.id === 'prefix-resource')?.status).toBe('pending');
    drain({ provenancePrefix: 'entity-update:' });
    expect(roleplay.listChanges(WORKSPACE).find(change => change.id === 'prefix-resource')?.status).toBe('applied');
  });

  test('accepts unlocked enrichment and leaves locked sheets pending', () => {
    const pending = { data: { description: { value: 'Updated description' } } };
    db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES ('review-sheet', ?, 'Characters', 'Review', '[]', '', ?, 'confirmed', 1, 1)`)
      .run(WORKSPACE, JSON.stringify({ aiPolicy: 'review', _enrichPending: pending }));
    db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES ('locked-sheet', ?, 'Characters', 'Locked', '[]', '', ?, 'confirmed', 1, 1)`)
      .run(WORKSPACE, JSON.stringify({ aiPolicy: 'locked', _enrichPending: pending }));
    roleplay.saveSettings(WORKSPACE, { autoApplyAll: true });
    const report = drain({ backlog: true, enrichmentOnly: true });
    expect(report.enrichment.acceptedIds).toEqual(['review-sheet']);
    const review = entitiesStore.listEntities({ workspaceId: WORKSPACE }).find((entity: any) => entity.id === 'review-sheet');
    const locked = entitiesStore.listEntities({ workspaceId: WORKSPACE }).find((entity: any) => entity.id === 'locked-sheet');
    expect(review.data._enrichPending).toBeUndefined();
    expect(locked.data._enrichPending).toEqual(pending);
  });

  test('rejects an entity merge failure without approving a duplicate', () => {
    const value = {
      referenceId: 'new:selka', name: 'Selka Venn', type: 'Characters', decision: 'new',
      identityEstablished: true, confidence: 0.5, description: 'A known person.', excerpt: 'Selka.',
    };
    const insert = db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, data, status, createdAt, last_modified)
      VALUES (?, ?, 'Characters', 'Selka Venn', '[]', '', '{}', ?, 1, 1)`);
    insert.run('provisional', WORKSPACE, 'proposed');
    insert.run('known', WORKSPACE, 'confirmed');
    db.prepare(`INSERT INTO roleplay_entity_changes
      (workspace_id, change_id, entity_id, created_entity, payload_json, status, provenance_id, created_at, resolved_at)
      VALUES (?, 'merge-failure', 'provisional', 1, ?, 'pending', 'turn-merge', 1, NULL)`)
      .run(WORKSPACE, JSON.stringify(value));
    roleplay.saveSettings(WORKSPACE, { autoApplyAll: true });
    entitiesStore.mergeEntity = () => { throw new Error('merge failed'); };
    drain({ backlog: true });
    expect(db.prepare("SELECT status FROM roleplay_entity_changes WHERE change_id = 'merge-failure'").get().status)
      .toBe('rejected');
    expect(db.prepare("SELECT COUNT(*) AS count FROM entities WHERE workspaceId = ? AND canonicalName = 'Selka Venn'").get(WORKSPACE).count).toBe(1);
  });

  test('rechecks hard limits when draining queued mechanics', () => {
    const health = roleplay.saveDefinition(WORKSPACE, {
      name: 'Health', key: 'health', color: '#dc2626', minimum: 0, maximum: 100,
      appliesTo: ['Characters'], updatePolicy: 'review', aiChangesMaximum: true,
    });
    roleplay.setTargetValue(WORKSPACE, health.id, 'entity', 'elias', { current: 100 });
    roleplay.proposeChange({
      id: 'maximum-backlog', workspaceId: WORKSPACE, definitionId: health.id, entityId: 'elias',
      delta: 0, maximumDelta: 5, source: 'ai', provenanceId: 'turn-maximum-backlog',
    });
    roleplay.saveDefinition(WORKSPACE, { ...health, aiChangesMaximum: false });

    const progression = new RoleplayProgression(db);
    const progressSettings = progression.getSettings(WORKSPACE);
    progression.saveSettings(WORKSPACE, {
      mode: 'levels',
      config: { ...progressSettings.config, policy: 'review', xp: { ...progressSettings.config.xp, aiOnlyAdds: false } },
    });
    progression.setMembers(WORKSPACE, [{ targetType: 'everyone', targetId: '' }]);
    progression.proposeChange({
      id: 'xp-backlog', workspaceId: WORKSPACE, entityId: 'elias', kind: 'xp', delta: -100,
      source: 'ai', provenanceId: 'turn-xp-backlog',
    });
    progression.saveSettings(WORKSPACE, { config: { ...progression.getSettings(WORKSPACE).config, xp: { ...progression.getSettings(WORKSPACE).config.xp, aiOnlyAdds: true } } });

    const skills = new RoleplaySkills(db);
    const skillSettings = skills.getSettings(WORKSPACE);
    skills.saveSettings(WORKSPACE, {
      enabled: true,
      config: { ...skillSettings.config, policy: 'review', aiCreates: true },
    });
    skills.setMembers(WORKSPACE, [{ targetType: 'everyone', targetId: '' }]);
    skills.proposeChange({
      id: 'skill-backlog', workspaceId: WORKSPACE, entityId: 'elias', kind: 'create', name: 'New Skill', rank: 0,
      source: 'ai', provenanceId: 'turn-skill-backlog',
    });
    skills.saveSettings(WORKSPACE, { config: { ...skills.getSettings(WORKSPACE).config, aiCreates: false } });

    const conditions = new RoleplayConditions(db);
    conditions.saveSettings(WORKSPACE, { enabled: true, updatePolicy: 'review', aiCreates: true });
    conditions.proposeChange({
      id: 'condition-backlog', workspaceId: WORKSPACE, entityId: 'elias', condition: 'Curse', kind: 'start',
      create: { description: 'A curse.' }, source: 'ai', provenanceId: 'turn-condition-backlog',
    });
    conditions.saveSettings(WORKSPACE, { aiCreates: false });

    roleplay.saveSettings(WORKSPACE, { autoApplyAll: true });
    drain({ backlog: true });
    const statuses = db.prepare(`SELECT change_id, status FROM roleplay_resource_changes
      WHERE change_id = 'maximum-backlog'
      UNION ALL SELECT change_id, status FROM roleplay_progress_changes WHERE change_id = 'xp-backlog'
      UNION ALL SELECT change_id, status FROM roleplay_skill_changes WHERE change_id = 'skill-backlog'
      UNION ALL SELECT change_id, status FROM roleplay_condition_changes WHERE change_id = 'condition-backlog'`).all();
    expect(statuses).toEqual(expect.arrayContaining([
      { change_id: 'maximum-backlog', status: 'rejected' },
      { change_id: 'xp-backlog', status: 'rejected' },
      { change_id: 'skill-backlog', status: 'rejected' },
      { change_id: 'condition-backlog', status: 'rejected' },
    ]));
    expect(roleplay.listEntityResources(WORKSPACE, 'elias').find(resource => resource.definitionId === health.id)?.maximum).toBe(100);
  });
});
