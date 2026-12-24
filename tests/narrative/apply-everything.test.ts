import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openFullSchemaDatabase, type FullSchemaDatabase } from '../database/full-schema-harness';
import { DEFAULT_ENTITY_CREATION_POLICY } from '../../src/shared/entity-creation-policy';
import { RoleplaySystem } from '../../src/main/features/narrative/roleplay-system';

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
