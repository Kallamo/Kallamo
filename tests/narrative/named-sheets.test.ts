import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runDatabaseMigrations } from '../../src/main/database/migrations.js';
import { namedSheets } from '../../src/main/features/narrative/retrieval/named-sheets';
import { openTestDatabase } from '../sqlite-test-database';

const WORKSPACE = 'workspace-desk';

describe('Worldbuild entries for a passage', () => {
  let directory: string;
  let db: Database.Database;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'kallamo-named-sheets-'));
    db = openTestDatabase(join(directory, 'state.db'));
    runDatabaseMigrations(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS entities (
        id TEXT PRIMARY KEY, workspaceId TEXT, type TEXT NOT NULL, canonicalName TEXT NOT NULL, aliases TEXT,
        lore TEXT, data TEXT, status TEXT NOT NULL, createdAt INTEGER, last_modified INTEGER
      );
      CREATE TABLE IF NOT EXISTS entity_links (
        id TEXT PRIMARY KEY, workspaceId TEXT, fromId TEXT, relType TEXT, toId TEXT, label TEXT, metadata_json TEXT, createdAt INTEGER
      );
    `);
    const add = (id: string, name: string, data: Record<string, unknown>, status = 'confirmed') => db.prepare(`
      INSERT INTO entities (id, workspaceId, type, canonicalName, aliases, lore, data, status) VALUES (?, ?, 'Characters', ?, '[]', NULL, ?, ?)
    `).run(id, WORKSPACE, name, JSON.stringify(data), status);
    add('rowan', 'Rowan Hale', { appearance: 'A broad ferryman. Grey beard.', personality: 'Quiet. Keeps promises.' });
    add('lila', 'Lila Hale', { appearance: 'Twelve, sharp-eyed.', personality: 'Bold.' });
    add('odo', 'Odo', { appearance: 'A thin clerk.', personality: 'Nervous. Counts everything twice.' });
    add('ghost', 'Wren', { appearance: 'Unreviewed.' }, 'proposed');
    db.prepare(`INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, label) VALUES ('l1', ?, 'rowan', 'connected_to', 'lila', 'daughter')`).run(WORKSPACE);
  });

  afterEach(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  test('the span gets full sheets, links included, even for someone not yet in a scene', () => {
    const [rowan] = namedSheets(db, WORKSPACE, { focus: 'Rowan pushed the ferry off the bank.' });
    expect(rowan).toMatchObject({ entityId: 'rowan', tier: 'sheet' });
    expect(rowan.text).toContain('Personality: Quiet. Keeps promises.');
    expect(rowan.text).toContain('Lila Hale');
  });

  test('names only in the surrounding text get cards, and nothing comes twice', () => {
    const entries = namedSheets(db, WORKSPACE, { focus: 'Rowan Hale waited.', around: 'Odo counted the coins while Rowan Hale waited.' });
    expect(entries.map(entry => [entry.entityId, entry.tier])).toEqual([['rowan', 'sheet'], ['odo', 'card']]);
  });

  test('a proposed entity and an unnamed passage bring nothing', () => {
    expect(namedSheets(db, WORKSPACE, { focus: 'Wren hid.' })).toEqual([]);
    expect(namedSheets(db, WORKSPACE, { focus: 'The river was high.' })).toEqual([]);
  });
});
