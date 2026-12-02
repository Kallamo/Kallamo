import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openTestDatabase } from '../sqlite-test-database';

const require = createRequire(import.meta.url);
const { closeScenarioOpening, openingScenario } = require('../../src/main/features/narrative/scenario-opening.js');

const WORKSPACE = 'workspace-scenario';
const SETTINGS = { scenarioName: 'Siege at dawn', scenarioSummary: 'The walls are breached.' };

describe('the opening Scenario', () => {
  let directory: string;
  let db: Database.Database;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'kallamo-scenario-'));
    db = openTestDatabase(join(directory, 'state.db'));
    db.exec(`
      CREATE TABLE workspace_ui_state (workspaceId TEXT NOT NULL, scope TEXT NOT NULL, valueJson TEXT, updatedAt INTEGER, PRIMARY KEY (workspaceId, scope));
      CREATE TABLE messages (id TEXT PRIMARY KEY, chatId TEXT, excluded INTEGER DEFAULT 0);
    `);
    db.prepare("INSERT INTO messages (id, chatId) VALUES ('reply-1', ?), ('reply-2', ?)").run(WORKSPACE, WORKSPACE);
  });

  afterEach(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  test('is read until the first scene ends, and stays closed after later ones', () => {
    expect(openingScenario(db, WORKSPACE, SETTINGS)).toEqual({ name: 'Siege at dawn', summary: 'The walls are breached.' });
    expect(closeScenarioOpening(db, WORKSPACE, 'reply-1')).toBe(true);
    expect(openingScenario(db, WORKSPACE, SETTINGS)).toBeNull();
    expect(closeScenarioOpening(db, WORKSPACE, 'reply-2')).toBe(false);
  });

  test('opens again when the reply that ended the scene is excluded or deleted', () => {
    closeScenarioOpening(db, WORKSPACE, 'reply-1');
    db.prepare("UPDATE messages SET excluded = 1 WHERE id = 'reply-1'").run();
    expect(openingScenario(db, WORKSPACE, SETTINGS)).not.toBeNull();
    closeScenarioOpening(db, WORKSPACE, 'reply-2');
    db.prepare("DELETE FROM messages WHERE id = 'reply-2'").run();
    expect(openingScenario(db, WORKSPACE, SETTINGS)).not.toBeNull();
  });

  test('an empty Scenario is never read', () => {
    expect(openingScenario(db, WORKSPACE, { scenarioName: ' ', scenarioSummary: '' })).toBeNull();
  });
});
