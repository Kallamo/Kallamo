import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openFullSchemaDatabase, type FullSchemaDatabase } from '../database/full-schema-harness';
import { DEFAULT_ENTITY_CREATION_POLICY } from '../../src/shared/entity-creation-policy';
import { RoleplaySystem } from '../../src/main/features/narrative/roleplay-system';
import { NarrativeStateSystem, type ExtractedNarrativeEvent } from '../../src/main/features/narrative/narrative-state';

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
