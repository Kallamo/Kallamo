import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runDatabaseMigrations } from '../../src/main/database/migrations.js';
import { RoleplaySystem } from '../../src/main/features/narrative/roleplay-system';
import { openTestDatabase } from '../sqlite-test-database';

describe('Kallamo roleplay system', () => {
  let directory: string;
  let db: Database.Database;
  let roleplay: RoleplaySystem;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'kallamo-roleplay-'));
    db = openTestDatabase(join(directory, 'roleplay.db'));
    db.pragma('foreign_keys = ON');
    runDatabaseMigrations(db);
    db.exec(`
      CREATE TABLE entities (
        id TEXT PRIMARY KEY, workspaceId TEXT, type TEXT NOT NULL,
        canonicalName TEXT NOT NULL, data TEXT, status TEXT NOT NULL
      );
      CREATE TABLE entity_links (
        id TEXT PRIMARY KEY, workspaceId TEXT, fromId TEXT, relType TEXT,
        toId TEXT, label TEXT, metadata_json TEXT, createdAt INTEGER
      );
    `);
    seedEntities();
    roleplay = new RoleplaySystem(db);
  });

  afterEach(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  test('stores workspace roleplay identity, scenario, and default update policy', () => {
    const settings = roleplay.saveSettings('workspace-one', {
      playerEntityId: 'elias', locationEntityId: 'gate', scenarioName: 'Siege at Dawn',
      defaultUpdatePolicy: 'review'
    });

    expect(settings).toMatchObject({
      workspaceId: 'workspace-one', playerEntityId: 'elias', locationEntityId: 'gate',
      scenarioName: 'Siege at Dawn', defaultUpdatePolicy: 'review'
    });
    expect(roleplay.getSettings('workspace-two').defaultUpdatePolicy).toBe('review');
  });

  test('inherits a resource from race and permits an entity override', () => {
    const health = roleplay.saveDefinition('workspace-one', {
      name: 'Health', key: 'health', color: '#dc2626', minimum: 0,
      maximum: 100, appliesTo: ['Characters', 'Creatures'],
      updatePolicy: 'review'
    });
    roleplay.setTargetValue('workspace-one', health.id, 'race', 'human', { base: 120 });

    expect(roleplay.listEntityResources('workspace-one', 'elias')[0]).toMatchObject({
      definitionId: health.id, current: 120, maximum: 120,
      parts: expect.objectContaining({ base: 120, baseFromGroup: true, groupId: 'human', adjustment: 0 })
    });

    roleplay.setTargetValue('workspace-one', health.id, 'entity', 'elias', { current: 80, adjustment: 15 });
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0]).toMatchObject({
      current: 80, maximum: 135, parts: expect.objectContaining({ base: 120, adjustment: 15 })
    });
  });

  test('supports species defaults and independent values for individual creatures', () => {
    const stamina = roleplay.saveDefinition('workspace-one', {
      name: 'Stamina', key: 'stamina', color: '#16a34a', minimum: 0,
      maximum: 60, appliesTo: ['Creatures'], updatePolicy: 'manual'
    });
    roleplay.setTargetValue('workspace-one', stamina.id, 'species', 'wolves', { base: 75 });
    db.prepare("INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, createdAt) VALUES ('wolf-species', 'workspace-one', 'wolf-one', 'is_race', 'wolves', 1)").run();

    expect(roleplay.listEntityResources('workspace-one', 'wolf-one')[0]).toMatchObject({
      current: 75, maximum: 75, parts: expect.objectContaining({ groupId: 'wolves', baseFromGroup: true })
    });
    roleplay.setTargetValue('workspace-one', stamina.id, 'entity', 'wolf-one', { current: 30 });
    expect(roleplay.listEntityResources('workspace-one', 'wolf-one')[0].current).toBe(30);
  });

  test('review changes remain pending until explicitly resolved', () => {
    const health = createHealth('review');
    roleplay.setTargetValue('workspace-one', health.id, 'entity', 'elias', { current: 100 });

    const change = roleplay.proposeChange({
      id: 'change-one', workspaceId: 'workspace-one', definitionId: health.id,
      entityId: 'elias', value: 80, source: 'ai', provenanceId: 'message-one'
    });

    expect(change.status).toBe('pending');
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(100);
    roleplay.resolveChange('workspace-one', change.id, 'approved');
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(80);
  });

  test('automatic changes apply once while manual resources reject AI proposals', () => {
    const automatic = createHealth('automatic');
    roleplay.setTargetValue('workspace-one', automatic.id, 'entity', 'elias', { current: 100 });
    const input = {
      id: 'change-auto', workspaceId: 'workspace-one', definitionId: automatic.id,
      entityId: 'elias', value: 70, source: 'ai' as const, provenanceId: 'message-auto'
    };

    expect(roleplay.proposeChange(input).status).toBe('applied');
    expect(roleplay.proposeChange(input).status).toBe('applied');
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(70);

    const manual = roleplay.saveDefinition('workspace-one', {
      name: 'Mana', key: 'mana', color: '#2563eb', minimum: 0, maximum: 40,
      appliesTo: ['Characters'], updatePolicy: 'manual'
    });
    expect(() => roleplay.proposeChange({ ...input, id: 'manual-ai', definitionId: manual.id }))
      .toThrow('manual-only');
  });

  test('clamps values, preserves history, and isolates workspaces', () => {
    const health = createHealth('automatic');
    roleplay.setTargetValue('workspace-one', health.id, 'entity', 'elias', { current: 100 });
    roleplay.proposeChange({
      id: 'overkill', workspaceId: 'workspace-one', definitionId: health.id,
      entityId: 'elias', value: -50, source: 'manual', provenanceId: 'configuration'
    });

    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(0);
    expect(roleplay.listChanges('workspace-one', 'elias')).toEqual([
      expect.objectContaining({ previousValue: 100, nextValue: 0, status: 'applied' })
    ]);
    expect(roleplay.listChanges('workspace-two', 'elias')).toEqual([]);
  });

  test('extracts hidden AI state metadata without exposing it in narrative text', () => {
    const health = createHealth('automatic');
    roleplay.setTargetValue('workspace-one', health.id, 'entity', 'elias', { current: 100 });

    const processed = roleplay.processAiResponse(
      'workspace-one', 'message-state',
      'The blade catches Elias across the shoulder.\n<!-- KALLAMO_ROLEPLAY_CHANGES [{"entityId":"elias","resourceKey":"health","value":82}] -->'
    );

    expect(processed.content).toBe('The blade catches Elias across the shoulder.');
    expect(processed.changes).toEqual([expect.objectContaining({ nextValue: 82, status: 'applied' })]);
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(82);
  });

  test('stores an active scene with participants, observers, and separate object presence', () => {
    roleplay.saveSettings('workspace-one', { playerEntityId: 'elias', defaultUpdatePolicy: 'review' });
    const scene = roleplay.saveScene('workspace-one', {
      locationId: 'gate', participantIds: ['elias', 'tess'],
      possibleObserverIds: ['tess'], objectIds: ['sword']
    });

    expect(scene).toMatchObject({
      locationId: 'gate', participantIds: ['elias', 'tess'],
      possibleObserverIds: [], objectIds: ['sword'],
      perspective: { access: 'subjective', focalSubjectId: 'elias' }
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM entity_links WHERE relType = 'owned_by'").get())
      .toEqual({ count: 0 });
    roleplay.saveSettings('workspace-one', { playerEntityId: 'tess' });
    expect(roleplay.getScene('workspace-one')?.perspective).toEqual({ access: 'subjective', focalSubjectId: 'tess' });
    expect(roleplay.getScene('workspace-one')?.participantIds).toEqual(['tess', 'elias']);
  });

  test('keeps the player in the scene and clears unsupported presence on location changes', () => {
    roleplay.saveSettings('workspace-one', { playerEntityId: 'elias' });
    roleplay.saveScene('workspace-one', { locationId: 'gate', participantIds: ['tess'], possibleObserverIds: ['elias'], objectIds: ['sword'] });
    expect(roleplay.getScene('workspace-one')).toMatchObject({ participantIds: ['elias', 'tess'], possibleObserverIds: [] });

    db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, data, status) VALUES ('tower', 'workspace-one', 'Locations', 'Tower', '{}', 'confirmed')").run();
    roleplay.saveScene('workspace-one', { locationId: 'tower' });
    expect(roleplay.getScene('workspace-one')).toMatchObject({ participantIds: ['elias'], possibleObserverIds: [], objectIds: [] });
  });

  test('keeps the cast when the user corrects the location, but not when the story moves', () => {
    roleplay.saveSettings('workspace-one', { playerEntityId: 'elias' });
    roleplay.saveScene('workspace-one', { locationId: 'gate', participantIds: ['tess'], objectIds: ['sword'] });
    db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, data, status) VALUES ('tower', 'workspace-one', 'Locations', 'Tower', '{}', 'confirmed')").run();

    roleplay.proposeSceneChange({ id: 'manual-move', workspaceId: 'workspace-one', patch: { locationId: 'tower' }, source: 'manual' });
    expect(roleplay.getScene('workspace-one')).toMatchObject({ locationId: 'tower', participantIds: ['elias', 'tess'], objectIds: [] });

    roleplay.saveSettings('workspace-one', { defaultUpdatePolicy: 'automatic' });
    roleplay.proposeSceneChange({ id: 'ai-move', workspaceId: 'workspace-one', patch: { locationId: 'gate' }, source: 'ai', provenanceId: 'message-move' });
    expect(roleplay.getScene('workspace-one')).toMatchObject({ locationId: 'gate', participantIds: ['elias'] });
  });

  test('stores nearby presence separately from participants and observers', () => {
    roleplay.saveSettings('workspace-one', { playerEntityId: 'elias' });
    const scene = roleplay.saveScene('workspace-one', {
      locationId: 'gate',
      participantIds: ['tess'],
      possibleObserverIds: [],
      nearbyIds: ['wolf-one']
    });

    expect(scene).toMatchObject({
      participantIds: ['elias', 'tess'],
      possibleObserverIds: [],
      nearbyIds: ['wolf-one']
    });
    roleplay.saveScene('workspace-one', { possibleObserverIds: ['wolf-one'], nearbyIds: ['wolf-one'] });
    expect(roleplay.getScene('workspace-one')).toMatchObject({
      possibleObserverIds: ['wolf-one'],
      nearbyIds: []
    });
  });

  test('inherits the nearest Location background through Inside links', () => {
    db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, data, status) VALUES ('kingdom', 'workspace-one', 'Locations', 'Kingdom', '{}', 'confirmed')").run();
    db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, data, status) VALUES ('tavern', 'workspace-one', 'Locations', 'Tavern', '{}', 'confirmed')").run();
    db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, data, status) VALUES ('room', 'workspace-one', 'Locations', 'Room', '{}', 'confirmed')").run();
    db.prepare("INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, createdAt) VALUES ('tavern-inside', 'workspace-one', 'tavern', 'inside', 'kingdom', 1)").run();
    db.prepare("INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, createdAt) VALUES ('room-inside', 'workspace-one', 'room', 'inside', 'tavern', 1)").run();

    roleplay.setLocationBackground('workspace-one', 'kingdom', 'C:\\art\\kingdom.png');
    expect(roleplay.getLocationBackground('workspace-one', 'room')).toEqual({
      locationId: 'room',
      imagePath: 'C:\\art\\kingdom.png',
      sourceLocationId: 'kingdom',
      inherited: true
    });

    roleplay.setLocationBackground('workspace-one', 'tavern', 'C:\\art\\tavern.png');
    expect(roleplay.getLocationBackground('workspace-one', 'room')).toMatchObject({
      imagePath: 'C:\\art\\tavern.png',
      sourceLocationId: 'tavern',
      inherited: true
    });
  });

  test('reviews atomic unique-item movement and quantity-bearing item-type transfers', () => {
    roleplay.saveSettings('workspace-one', { defaultUpdatePolicy: 'review' });
    db.prepare("INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, metadata_json, createdAt) VALUES ('owner-sword', 'workspace-one', 'unique-sword', 'owned_by', 'elias', '{\"quantity\":1}', 1)").run();
    db.prepare("INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, metadata_json, createdAt) VALUES ('potions-elias', 'workspace-one', 'potion', 'carried_by', 'elias', '{\"quantity\":3}', 1)").run();

    const unique = roleplay.proposeInventoryChange({
      id: 'move-sword', workspaceId: 'workspace-one', source: 'ai',
      patch: { itemId: 'unique-sword', fromHolderId: 'elias', toHolderId: 'tess' }
    });
    expect(unique.status).toBe('pending');
    roleplay.resolveInventoryChange('workspace-one', unique.id, 'approved');
    expect(db.prepare("SELECT toId FROM entity_links WHERE fromId = 'unique-sword' AND relType = 'owned_by'").all()).toEqual([{ toId: 'tess' }]);

    const quantity = roleplay.proposeInventoryChange({
      id: 'give-potion', workspaceId: 'workspace-one', source: 'ai',
      patch: { itemId: 'potion', fromHolderId: 'elias', toHolderId: 'tess', quantity: 1 }
    });
    roleplay.resolveInventoryChange('workspace-one', quantity.id, 'approved');
    const rows = db.prepare("SELECT toId, metadata_json FROM entity_links WHERE fromId = 'potion' AND relType = 'carried_by' ORDER BY toId").all() as Array<{ toId: string; metadata_json: string }>;
    expect(rows.map(row => ({ holder: row.toId, quantity: JSON.parse(row.metadata_json).quantity }))).toEqual([
      { holder: 'elias', quantity: 2 }, { holder: 'tess', quantity: 1 }
    ]);
  });

  test('picks a unique item up from where it lies and equips it', () => {
    roleplay.saveSettings('workspace-one', { defaultUpdatePolicy: 'automatic' });
    db.prepare("INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, metadata_json, createdAt) VALUES ('sword-floor', 'workspace-one', 'unique-sword', 'located_in', 'gate', '{\"quantity\":1}', 1)").run();

    roleplay.proposeInventoryChange({
      id: 'pick-sword', workspaceId: 'workspace-one', source: 'ai',
      patch: { itemId: 'unique-sword', fromLocationId: 'gate', toHolderId: 'elias', equipped: true }
    });

    expect(db.prepare("SELECT relType, toId FROM entity_links WHERE fromId = 'unique-sword'").all()).toEqual([{ relType: 'owned_by', toId: 'elias' }]);
    expect(roleplay.listInventory('workspace-one', 'elias').find(item => item.itemId === 'unique-sword')).toMatchObject({ equipped: true });
  });

  test('tracks equipment and permits dropping item quantities at a Location', () => {
    roleplay.saveSettings('workspace-one', { defaultUpdatePolicy: 'automatic' });
    db.prepare("INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, metadata_json, createdAt) VALUES ('potions-elias', 'workspace-one', 'potion', 'carried_by', 'elias', '{\"quantity\":3}', 1)").run();

    expect(roleplay.setEquipped('workspace-one', 'elias', 'potion', true)[0]).toMatchObject({
      itemId: 'potion',
      quantity: 3,
      equipped: true
    });
    roleplay.proposeInventoryChange({
      id: 'unequip-potions',
      workspaceId: 'workspace-one',
      source: 'ai',
      patch: { itemId: 'potion', holderId: 'elias', equipped: false }
    });
    expect(roleplay.listInventory('workspace-one', 'elias')[0]).toMatchObject({ quantity: 3, equipped: false });
    roleplay.setEquipped('workspace-one', 'elias', 'potion', true);
    roleplay.proposeInventoryChange({
      id: 'drop-potions',
      workspaceId: 'workspace-one',
      source: 'manual',
      patch: { itemId: 'potion', fromHolderId: 'elias', locationId: 'gate', quantity: 2, equipped: false }
    });

    expect(roleplay.listInventory('workspace-one', 'elias')[0]).toMatchObject({ quantity: 1, equipped: false });
    expect(db.prepare("SELECT quantity FROM roleplay_location_inventory WHERE workspace_id = 'workspace-one' AND location_id = 'gate' AND item_id = 'potion'").get())
      .toEqual({ quantity: 2 });
    roleplay.proposeInventoryChange({
      id: 'pick-up-potions',
      workspaceId: 'workspace-one',
      source: 'manual',
      patch: { itemId: 'potion', fromLocationId: 'gate', toHolderId: 'elias', quantity: 2 }
    });
    expect(roleplay.listInventory('workspace-one', 'elias')[0]).toMatchObject({ quantity: 3 });
    expect(db.prepare("SELECT quantity FROM roleplay_location_inventory WHERE workspace_id = 'workspace-one' AND location_id = 'gate' AND item_id = 'potion'").get())
      .toBeUndefined();
  });

  test('consolidates duplicate inventory relations by item identity without merging different items by name', () => {
    db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, data, status) VALUES ('unique-sword-copy', 'workspace-one', 'Items', 'Moonblade', ?, 'confirmed')")
      .run(JSON.stringify({ itemNature: 'unique', itemType: 'Weapon' }));
    const insert = db.prepare('INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, metadata_json, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)');
    insert.run('unique-sword-a', 'workspace-one', 'unique-sword', 'owned_by', 'elias', '{"quantity":1}', 1);
    insert.run('unique-sword-b', 'workspace-one', 'unique-sword', 'owned_by', 'elias', '{"quantity":1}', 2);
    insert.run('unique-copy', 'workspace-one', 'unique-sword-copy', 'owned_by', 'elias', '{"quantity":1}', 3);
    insert.run('potions-a', 'workspace-one', 'potion', 'carried_by', 'elias', '{"quantity":2}', 4);
    insert.run('potions-b', 'workspace-one', 'potion', 'carried_by', 'elias', '{"quantity":3}', 5);

    expect(roleplay.listInventory('workspace-one', 'elias')).toEqual([
      expect.objectContaining({ itemId: 'potion', quantity: 5 }),
      expect.objectContaining({ itemId: 'unique-sword', name: 'Moonblade', quantity: 1 }),
      expect.objectContaining({ itemId: 'unique-sword-copy', name: 'Moonblade', quantity: 1 })
    ]);
  });

  test('reviews AI scene changes and applies batch resource assignments', () => {
    roleplay.saveSettings('workspace-one', { playerEntityId: 'elias', defaultUpdatePolicy: 'review' });
    roleplay.saveScene('workspace-one', { participantIds: ['elias'] });
    const sceneChange = roleplay.proposeSceneChange({
      id: 'scene-change', workspaceId: 'workspace-one', source: 'ai',
      provenanceId: 'message-scene', patch: { locationId: 'gate', participantIds: ['elias', 'tess'] }
    });
    expect(sceneChange.status).toBe('pending');
    expect(roleplay.getScene('workspace-one')?.participantIds).toEqual(['elias']);
    roleplay.resolveSceneChange('workspace-one', sceneChange.id, 'approved');
    expect(roleplay.getScene('workspace-one')).toMatchObject({ locationId: 'gate', participantIds: ['elias', 'tess'] });

    const health = createHealth('review');
    roleplay.setTargetValues('workspace-one', health.id, 'entity', ['elias', 'tess'], { current: 70 });
    expect(roleplay.listAssignments('workspace-one')).toHaveLength(2);
  });

  test('drops AI scene ids that name no entity before review', () => {
    roleplay.saveSettings('workspace-one', { playerEntityId: 'elias', defaultUpdatePolicy: 'review' });
    roleplay.saveScene('workspace-one', { locationId: 'gate', participantIds: ['elias'] });
    const change = roleplay.proposeSceneChange({
      id: 'invented-ids', workspaceId: 'workspace-one', source: 'ai', provenanceId: 'message-invented',
      patch: { participantIds: ['tess', 'ghost-one'], nearbyIds: ['ghost-two'] }
    });
    expect(change.patch).toEqual({ participantIds: ['tess'] });
    roleplay.resolveSceneChange('workspace-one', change.id, 'approved');
    expect(roleplay.getScene('workspace-one')?.participantIds).toEqual(['elias', 'tess']);

    expect(() => roleplay.proposeSceneChange({
      id: 'only-invented', workspaceId: 'workspace-one', source: 'ai', provenanceId: 'message-only',
      patch: { nearbyIds: ['ghost-three'] }
    })).toThrow();
  });

  test('a removed entity carried in the scene does not block a later change', () => {
    roleplay.saveSettings('workspace-one', { playerEntityId: 'elias', defaultUpdatePolicy: 'review' });
    roleplay.saveScene('workspace-one', { locationId: 'gate', participantIds: ['tess'] });
    db.prepare("DELETE FROM entities WHERE id = 'tess'").run();
    const change = roleplay.proposeSceneChange({
      id: 'after-removal', workspaceId: 'workspace-one', source: 'ai', provenanceId: 'message-removal',
      patch: { objectIds: ['sword'] }
    });
    roleplay.resolveSceneChange('workspace-one', change.id, 'approved');
    expect(roleplay.getScene('workspace-one')).toMatchObject({ participantIds: ['elias'], objectIds: ['sword'] });
  });

  test('places a character approved after its turn where the turn saw it, until a later turn', () => {
    roleplay.saveSettings('workspace-one', { playerEntityId: 'elias' });
    roleplay.saveScene('workspace-one', { locationId: 'gate', participantIds: ['elias'] });
    db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, data, status) VALUES ('stranger', 'workspace-one', 'Characters', 'Stranger', '{}', 'confirmed')").run();
    const frame = db.prepare("INSERT INTO roleplay_message_frames (workspace_id, origin_id, start_json, end_json, advance_json, created_at, updated_at) VALUES ('workspace-one', ?, '{}', '{}', NULL, ?, ?)");
    frame.run('turn-one', 1, 1);

    expect(roleplay.placeApprovedEntity('workspace-one', { entityId: 'stranger', presence: 'nearby', provenanceId: 'turn-one' })).toBe(true);
    expect(roleplay.getScene('workspace-one')).toMatchObject({ participantIds: ['elias'], nearbyIds: ['stranger'] });
    expect(roleplay.placeApprovedEntity('workspace-one', { entityId: 'stranger', presence: 'participant', provenanceId: 'turn-one' })).toBe(false);

    db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, data, status) VALUES ('late', 'workspace-one', 'Characters', 'Late', '{}', 'confirmed')").run();
    frame.run('turn-two', 2, 2);
    expect(roleplay.placeApprovedEntity('workspace-one', { entityId: 'late', presence: 'participant', provenanceId: 'turn-one' })).toBe(false);
    expect(roleplay.placeApprovedEntity('workspace-one', { entityId: 'late', presence: 'absent', provenanceId: 'turn-two' })).toBe(false);
  });

  test('deletes a resource together with its value history', () => {
    const health = createHealth('automatic');
    roleplay.proposeChange({
      id: 'history-entry', workspaceId: 'workspace-one', definitionId: health.id,
      entityId: 'elias', value: 75, source: 'manual'
    });

    expect(() => roleplay.deleteDefinition('workspace-one', health.id)).not.toThrow();
    expect(roleplay.listDefinitions('workspace-one')).toEqual([]);
    expect(roleplay.listChanges('workspace-one')).toEqual([]);
  });

  test('an approved change moves the value as it is at approval, not as it was when proposed', () => {
    const health = createHealth('review');
    roleplay.setTargetValue('workspace-one', health.id, 'entity', 'elias', { current: 100 });
    const loss = roleplay.proposeChange({
      id: 'bolt', workspaceId: 'workspace-one', definitionId: health.id,
      entityId: 'elias', delta: -26, reason: 'Crossbow bolt', source: 'ai', provenanceId: 'turn-41'
    });
    roleplay.proposeChange({
      id: 'potion', workspaceId: 'workspace-one', definitionId: health.id,
      entityId: 'elias', value: 60, source: 'manual'
    });

    expect(loss).toMatchObject({ status: 'pending', delta: -26, reason: 'Crossbow bolt' });
    roleplay.resolveChange('workspace-one', loss.id, 'approved');
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(34);
    expect(roleplay.listChanges('workspace-one', 'elias').find(change => change.id === 'bolt'))
      .toMatchObject({ previousValue: 60, nextValue: 34, status: 'applied' });
  });

  test('a chosen resource belongs only to who was given it, directly or through their race', () => {
    const mana = roleplay.saveDefinition('workspace-one', {
      name: 'Mana', key: 'mana', color: '#2563eb', minimum: 0, maximum: 50,
      appliesTo: [], scope: 'chosen', updatePolicy: 'review'
    });

    expect(roleplay.listEntityResources('workspace-one', 'tess')).toEqual([]);
    roleplay.setTargetValue('workspace-one', mana.id, 'race', 'human', {});
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0]).toMatchObject({ key: 'mana', current: 50, maximum: 50 });
    expect(roleplay.listEntityResources('workspace-one', 'tess')).toEqual([]);
  });

  test('story time recovers a resource for the given people and stops at the highest value', () => {
    const health = roleplay.saveDefinition('workspace-one', {
      name: 'Health', key: 'health', color: '#dc2626', minimum: 0, maximum: 100,
      appliesTo: ['Characters'], updatePolicy: 'automatic', timeRate: 2, timeDirection: 'recovers'
    });
    roleplay.setTargetValue('workspace-one', health.id, 'entity', 'elias', { current: 80 });

    const changes = roleplay.applyElapsedTime('workspace-one', 'turn-9', 8 * 60, ['elias', 'tess']);
    expect(changes).toEqual([expect.objectContaining({ entityId: 'elias', source: 'time', nextValue: 96, reason: '8 hours passed' })]);
    roleplay.applyElapsedTime('workspace-one', 'turn-10', 8 * 60, ['elias']);
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(100);
  });

  test('a slow drain is banked until it moves the shown value, once per turn', () => {
    const oxygen = roleplay.saveDefinition('workspace-one', {
      name: 'Oxygen', key: 'oxygen', color: '#16a34a', minimum: 0, maximum: 100,
      appliesTo: ['Characters'], updatePolicy: 'automatic', timeRate: 4, timeDirection: 'drains', timePeriod: 'day'
    });
    roleplay.setTargetValue('workspace-one', oxygen.id, 'entity', 'elias', { current: 31 });
    const remainder = () => (db.prepare(`
      SELECT time_remainder AS value FROM roleplay_resource_values WHERE definition_id = ? AND target_id = 'elias'
    `).get(oxygen.id) as { value: number }).value;

    // 55 minutes of a 4-a-day drain is about 0.15: seven turns before a whole point shows.
    const perTurn = Array.from({ length: 7 }, (_, index) => roleplay.applyElapsedTime('workspace-one', `turn-${index}`, 55, ['elias']));
    expect(perTurn.slice(0, 6).every(changes => changes.length === 0)).toBe(true);
    expect(perTurn[6]).toEqual([expect.objectContaining({ previousValue: 31, nextValue: 30, delta: -1, reason: '55 minutes passed' })]);
    expect(remainder()).toBeCloseTo(1 - 7 * 55 * 4 / 1440, 4);

    const banked = remainder();
    expect(roleplay.applyElapsedTime('workspace-one', 'turn-6', 55, ['elias'])).toEqual([]);
    expect(remainder()).toBe(banked);
  });

  test('a resource with one decimal follows a day of the calendar\'s own length', () => {
    db.prepare('INSERT INTO worldbuild_calendars (workspace_id, definition_json, updated_at) VALUES (?, ?, ?)')
      .run('workspace-one', JSON.stringify({ hoursPerDay: 20 }), 1);
    const oxygen = roleplay.saveDefinition('workspace-one', {
      name: 'Oxygen', key: 'oxygen', color: '#16a34a', minimum: 0, maximum: 100, decimals: 1,
      appliesTo: ['Characters'], updatePolicy: 'automatic', timeRate: 4, timeDirection: 'drains', timePeriod: 'day'
    });
    roleplay.setTargetValue('workspace-one', oxygen.id, 'entity', 'elias', { current: 10 });

    expect(roleplay.applyElapsedTime('workspace-one', 'turn-1', 60, ['elias'])).toEqual([
      expect.objectContaining({ previousValue: 10, nextValue: 9.8, delta: -0.2 })
    ]);
    for (let turn = 2; turn <= 4; turn += 1) roleplay.applyElapsedTime('workspace-one', `turn-${turn}`, 60, ['elias']);
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(9.2);
  });

  test('time stops at either end of a resource and banks nothing past it', () => {
    const stamina = roleplay.saveDefinition('workspace-one', {
      name: 'Stamina', key: 'stamina', color: '#f59e0b', minimum: 0, maximum: 100,
      appliesTo: ['Characters'], updatePolicy: 'automatic', timeRate: 1, timeDirection: 'recovers'
    });
    const hunger = roleplay.saveDefinition('workspace-one', {
      name: 'Hunger', key: 'hunger', color: '#a16207', minimum: 0, maximum: 10,
      appliesTo: ['Characters'], updatePolicy: 'automatic', timeRate: 2, timeDirection: 'drains'
    });
    roleplay.setTargetValue('workspace-one', stamina.id, 'entity', 'elias', { current: 99 });
    roleplay.setTargetValue('workspace-one', hunger.id, 'entity', 'elias', { current: 1 });
    const banked = (definitionId: string) => (db.prepare(`
      SELECT time_remainder AS value FROM roleplay_resource_values WHERE definition_id = ? AND target_id = 'elias'
    `).get(definitionId) as { value: number }).value;

    const changes = roleplay.applyElapsedTime('workspace-one', 'turn-1', 90, ['elias']);
    expect(changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ definitionId: stamina.id, nextValue: 100 }),
      expect.objectContaining({ definitionId: hunger.id, nextValue: 0 })
    ]));
    expect(banked(stamina.id)).toBe(0);
    expect(banked(hunger.id)).toBe(0);
    expect(roleplay.applyElapsedTime('workspace-one', 'turn-2', 90, ['elias'])).toEqual([]);
  });

  test('values keep only the decimals the resource allows, however they are moved', () => {
    const focus = roleplay.saveDefinition('workspace-one', {
      name: 'Focus', key: 'focus', color: '#7c3aed', minimum: 0, maximum: 50, decimals: 1,
      appliesTo: ['Characters'], updatePolicy: 'automatic'
    });
    roleplay.setTargetValue('workspace-one', focus.id, 'entity', 'elias', { current: 31.3 });
    for (let step = 0; step < 3; step += 1) {
      roleplay.proposeChange({ id: `drop-${step}`, workspaceId: 'workspace-one', definitionId: focus.id, entityId: 'elias', delta: -0.1, source: 'manual' });
    }
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(31);

    roleplay.saveDefinition('workspace-one', { ...focus, decimals: 0 });
    roleplay.proposeChange({ id: 'set', workspaceId: 'workspace-one', definitionId: focus.id, entityId: 'elias', value: 7.46, source: 'manual' });
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].current).toBe(7);
  });

  test('the decimals migration rounds values that earlier betas stored with float noise', () => {
    const oxygen = roleplay.saveDefinition('workspace-one', {
      name: 'Oxygen', key: 'oxygen', color: '#16a34a', minimum: 0, maximum: 100,
      appliesTo: ['Characters'], updatePolicy: 'automatic'
    });
    db.prepare(`
      INSERT INTO roleplay_resource_values (workspace_id, definition_id, target_type, target_id, current_value, adjustment, version, updated_at)
      VALUES ('workspace-one', ?, 'entity', 'elias', 31.129999999999992, 0, 1, 1)
    `).run(oxygen.id);
    db.prepare(`
      INSERT INTO roleplay_resource_changes (workspace_id, change_id, definition_id, entity_id, previous_value, next_value, delta, status, source, created_at)
      VALUES ('workspace-one', 'old', ?, 'elias', 31.27999999999999, 31.129999999999992, -0.15000000000000002, 'applied', 'time', 1)
    `).run(oxygen.id);
    db.prepare("DELETE FROM schema_migrations WHERE id = 'roleplay_resource_decimals_v1'").run();
    runDatabaseMigrations(db);

    expect((db.prepare("SELECT current_value AS value FROM roleplay_resource_values WHERE target_id = 'elias'").get() as { value: number }).value).toBe(31);
    expect(roleplay.listChanges('workspace-one', 'elias')[0]).toMatchObject({ previousValue: 31.28, nextValue: 31.13, delta: -0.15 });
  });

  test('the AI changes a maximum only where the resource allows it, and always for review', () => {
    const health = createHealth('automatic');
    const lasting = {
      id: 'training', workspaceId: 'workspace-one', definitionId: health.id, entityId: 'elias',
      delta: 0, maximumDelta: 10, reason: 'Weeks of training', source: 'ai' as const, provenanceId: 'turn-12'
    };
    expect(() => roleplay.proposeChange(lasting)).toThrow('cannot change this maximum');

    roleplay.saveDefinition('workspace-one', { ...health, aiChangesMaximum: true, maximumRule: 'Only lasting training' });
    const change = roleplay.proposeChange(lasting);
    expect(change).toMatchObject({ status: 'pending', maximumDelta: 10 });
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].maximum).toBe(100);

    roleplay.resolveChange('workspace-one', change.id, 'approved');
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0]).toMatchObject({
      current: 110, maximum: 110, parts: expect.objectContaining({ adjustment: 10 })
    });
  });

  test('editing a race base moves every member and keeps their own adjustment', () => {
    const health = createHealth('review');
    roleplay.setTargetValue('workspace-one', health.id, 'entity', 'elias', { adjustment: 20 });
    roleplay.setTargetValue('workspace-one', health.id, 'race', 'human', { base: 150 });
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].maximum).toBe(170);

    roleplay.setTargetValue('workspace-one', health.id, 'entity', 'elias', { current: 160 });
    roleplay.setTargetValue('workspace-one', health.id, 'race', 'human', { base: 90 });
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0]).toMatchObject({ current: 110, maximum: 110 });
    expect(roleplay.listAssignments('workspace-one').find(row => row.targetId === 'elias')).toMatchObject({ current: 110, adjustment: 20 });

    roleplay.setTargetValue('workspace-one', health.id, 'race', 'human', { base: null });
    expect(roleplay.listEntityResources('workspace-one', 'elias')[0].maximum).toBe(120);
    expect(roleplay.listAssignments('workspace-one').some(row => row.targetType === 'race')).toBe(false);
  });

  test('a resource for everyone reaches characters and specific beings alike, whatever older rows say', () => {
    const health = createHealth('review');
    db.prepare('UPDATE roleplay_resource_definitions SET applies_to_json = ?').run(JSON.stringify(['Characters']));
    expect(roleplay.listEntityResources('workspace-one', 'wolf-one')).toEqual([expect.objectContaining({ definitionId: health.id, maximum: 100 })]);
    expect(roleplay.listEntityResources('workspace-one', 'elias')).toHaveLength(1);
  });

  function createHealth(updatePolicy: 'manual' | 'review' | 'automatic') {
    return roleplay.saveDefinition('workspace-one', {
      name: 'Health', key: 'health', color: '#dc2626', minimum: 0,
      maximum: 100, appliesTo: ['Characters'], updatePolicy
    });
  }

  function seedEntities() {
    const insert = db.prepare('INSERT INTO entities (id, workspaceId, type, canonicalName, data, status) VALUES (?, ?, ?, ?, ?, ?)');
    insert.run('elias', 'workspace-one', 'Characters', 'Elias', '{}', 'confirmed');
    insert.run('tess', 'workspace-one', 'Characters', 'Tess', '{}', 'confirmed');
    insert.run('human', 'workspace-one', 'Races', 'Human', '{}', 'confirmed');
    insert.run('gate', 'workspace-one', 'Locations', 'Northern Gate', '{}', 'confirmed');
    insert.run('sword', 'workspace-one', 'Items', 'Iron Sword', '{}', 'confirmed');
    insert.run('unique-sword', 'workspace-one', 'Items', 'Moonblade', JSON.stringify({ itemNature: 'unique', itemType: 'Weapon' }), 'confirmed');
    insert.run('potion', 'workspace-one', 'Items', 'Healing Potion', JSON.stringify({ itemNature: 'type', itemType: 'Consumable' }), 'confirmed');
    insert.run('wolf-one', 'workspace-one', 'Creatures', 'Ash Wolf', JSON.stringify({ scope: 'individual' }), 'confirmed');
    insert.run('wolves', 'workspace-one', 'Creatures', 'Ash Wolves', JSON.stringify({ scope: 'group' }), 'confirmed');
    db.prepare('INSERT INTO entity_links (id, workspaceId, fromId, relType, toId) VALUES (?, ?, ?, ?, ?)')
      .run('race-elias', 'workspace-one', 'elias', 'is_race', 'human');
  }
});
