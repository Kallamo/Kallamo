import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runDatabaseMigrations } from '../../src/main/database/migrations.js';
import { NarrativeStateSystem } from '../../src/main/features/narrative/narrative-state';
import { assembleContext } from '../../src/main/features/narrative/retrieval/assembler';
import { briefPrompt, NameIndex, parseBrief, mergeNeeds, namedNeeds, type SkillRef } from '../../src/main/features/narrative/retrieval/needs';
import { linkedNames } from '../../src/main/features/narrative/retrieval/linked-names';
import { RoleplaySkills } from '../../src/main/features/narrative/roleplay-skills';
import type { SceneInput, SceneStateSource } from '../../src/main/features/narrative/retrieval/scene-core';
import { openTestDatabase } from '../sqlite-test-database';

const WORKSPACE = 'workspace-retrieval';
const estimate = (text: string) => Math.max(1, Math.ceil(text.length / 4));
const source: SceneStateSource = { stateLines: () => [], sceneMemory: () => '', alwaysInContextIds: () => [] };

describe('Need-driven context assembly', () => {
  let directory: string;
  let db: Database.Database;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'kallamo-retrieval-'));
    db = openTestDatabase(join(directory, 'state.db'));
    db.pragma('foreign_keys = ON');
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
    const add = (id: string, type: string, name: string, data: Record<string, unknown>, aliases: string[] = []) => db.prepare(`
      INSERT INTO entities (id, workspaceId, type, canonicalName, aliases, lore, data, status) VALUES (?, ?, ?, ?, ?, NULL, ?, 'confirmed')
    `).run(id, WORKSPACE, type, name, JSON.stringify(aliases), JSON.stringify(data));
    add('elias', 'Characters', 'Elias', { appearance: 'A tall smith with burned hands. He limps.', personality: 'Patient and dry. He hates waste.', showBirthday: true, birthDate: { eraId: 'x', year: 3, month: 1, day: 1 } });
    add('tess', 'Characters', 'Tess', { appearance: 'Short and quick. Ink on her fingers.', personality: 'Curious. Talks too much.' });
    add('golem', 'Creatures', 'Iron Warden', { appearance: 'A siege construct of black iron. Two meters tall.', abilities: 'Cold shock from its core. Climbs walls.' });
    add('mara', 'Characters', 'Mara', { appearance: 'A courier with a red scarf. Never sits.', personality: 'Blunt. Loyal.' });
    add('lore', 'System', 'Weather Lore', { content: 'Weather Lore lets a holder read the sky a day ahead.' }, ['weather lore']);
    add('guild', 'Factions', 'Harbor Guild', { description: 'Merchants who run the docks.' });
  });

  afterEach(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const scene: SceneInput = { locationId: null, participantIds: ['elias', 'tess', 'golem'], possibleObserverIds: [], nearbyIds: [], objectIds: [], playerId: 'elias' };

  test('everyone present gets a sheet, a named absent person a card, a rule its full text', async () => {
    const result = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'I use weather lore on the clouds and think of Mara.', lastReply: '',
      scene, ceiling: 20000, estimateTokens: estimate, source
    });
    expect(result.context).toContain('Iron Warden (Creatures)\nAppearance: A siege construct');
    expect(result.context).toContain('Abilities: Cold shock from its core. Climbs walls.');
    expect(result.context).toContain('Mara (Characters)');
    expect(result.context).not.toContain('Never sits.\nPersonality: Blunt. Loyal.\nStatus');
    expect(result.context).toContain('Weather Lore lets a holder read');
    expect(result.context).not.toContain('Show Birthday');
    expect(result.context).not.toContain('"eraId"');
    expect(result.report.needs.map(need => need.kind).sort()).toEqual(['entity', 'open', 'rule']);
  });

  test('the opening Scenario frames the scene, and is gone once it is closed', async () => {
    const run = (scenario: SceneInput['scenario']) => assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'I look around.', lastReply: '',
      scene: { ...scene, scenario }, ceiling: 20000, estimateTokens: estimate, source
    });
    expect((await run({ name: 'Siege at dawn', summary: 'The walls are breached.' })).context)
      .toContain('not Worldbuild canon): Siege at dawn. The walls are breached.');
    expect((await run(null)).context).not.toContain('Opening situation');
  });

  test('links read from both sides: a faction lists its members, a place its staff and what it keeps', async () => {
    const insert = db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, aliases, lore, data, status) VALUES (?, ?, ?, ?, '[]', NULL, '{}', 'confirmed')");
    insert.run('tavern', WORKSPACE, 'Locations', 'The Tavern');
    insert.run('ale', WORKSPACE, 'Items', 'Barrel of Ale');
    const link = db.prepare('INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, label) VALUES (?, ?, ?, ?, ?, ?)');
    link.run('l1', WORKSPACE, 'tess', 'works_at', 'tavern', 'Cook');
    link.run('l2', WORKSPACE, 'mara', 'member_of', 'guild', 'Captain');
    link.run('l3', WORKSPACE, 'ale', 'located_in', 'tavern', null);
    link.run('l4', WORKSPACE, 'elias', 'related_to', 'mara', 'Mentor');

    const result = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'I ask about the Harbor Guild.', lastReply: '',
      scene: { ...scene, locationId: 'tavern' }, ceiling: 20000, estimateTokens: estimate, source
    });
    expect(result.context).toContain('Members: Mara (Captain)');
    expect(result.context).toContain('Works here: Tess (Cook)');
    expect(result.context).toContain('Works at: The Tavern (Cook)');
    expect(result.context).toContain('Relationships: Mara (Mentor)');
    expect(result.context).toContain('Kept here: Barrel of Ale');
  });

  test('the scene\'s place comes whole; a room brings the place around it, anywhere else the places beside it are named', async () => {
    const insert = db.prepare("INSERT INTO entities (id, workspaceId, type, canonicalName, aliases, lore, data, status) VALUES (?, ?, 'Locations', ?, '[]', NULL, ?, 'confirmed')");
    insert.run('town', WORKSPACE, 'Saltmere', JSON.stringify({ size: 'area', description: 'A fishing town.' }));
    insert.run('house', WORKSPACE, 'Harlow House', JSON.stringify({ size: 'place', description: 'Two floors. The kitchen and the study are downstairs, the bedrooms upstairs.' }));
    insert.run('kitchen', WORKSPACE, 'Kitchen', JSON.stringify({ size: 'spot', description: 'Warm and low. A back door opens on the yard.' }));
    insert.run('study', WORKSPACE, 'Study', JSON.stringify({ size: 'spot', description: 'Shelves to the ceiling.' }));
    insert.run('docks', WORKSPACE, 'Docks', JSON.stringify({ size: 'place', description: 'Wet planks.' }));
    const link = db.prepare("INSERT INTO entity_links (id, workspaceId, fromId, relType, toId) VALUES (?, ?, ?, 'inside', ?)");
    link.run('i1', WORKSPACE, 'kitchen', 'house');
    link.run('i2', WORKSPACE, 'study', 'house');
    link.run('i3', WORKSPACE, 'house', 'town');
    link.run('i4', WORKSPACE, 'docks', 'town');
    const at = (locationId: string) => assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'I look around.', lastReply: '',
      scene: { ...scene, locationId }, ceiling: 20000, estimateTokens: estimate, source
    });

    const kitchen = (await at('kitchen')).context;
    expect(kitchen).toContain('A back door opens on the yard.');
    expect(kitchen).toContain('the bedrooms upstairs.');
    expect(kitchen).toContain('Places inside: Kitchen, Study');
    expect(kitchen).not.toContain('A fishing town.');

    const house = (await at('house')).context;
    expect(house).toContain('the bedrooms upstairs.');
    expect(house).toContain('Also inside Saltmere: Docks');
    expect(house).not.toContain('A fishing town.');
  });

  test('a name the turn does not write and no need asks for stays out', async () => {
    const result = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'I strike the iron.', lastReply: '',
      scene, ceiling: 20000, estimateTokens: estimate, source
    });
    expect(result.context).not.toContain('Harbor Guild');
    expect(result.context).not.toContain('Mara');
    // Without a planner the turn's own words are still searched, and found nothing here.
    expect(result.report.needs).toEqual([expect.objectContaining({ kind: 'open', source: 'message', items: 0 })]);
  });

  test('the ceiling shrinks what the turn asked for before it touches the scene', async () => {
    const roomy = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'Mara and the Harbor Guild.', lastReply: '',
      scene, ceiling: 20000, estimateTokens: estimate, source,
      brief: { needs: [{ kind: 'entity', label: 'Mara', entities: ['Mara'], use: 'acts' }] }
    });
    const tight = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'Mara and the Harbor Guild.', lastReply: '',
      scene, ceiling: Math.floor(roomy.usedTokens * 0.8), estimateTokens: estimate, source,
      brief: { needs: [{ kind: 'entity', label: 'Mara', entities: ['Mara'], use: 'acts' }] }
    });
    expect(roomy.report.degraded).toEqual([]);
    expect(tight.report.degraded.length).toBeGreaterThan(0);
    expect(tight.report.degraded.every(step => !['entity:elias', 'entity:tess', 'entity:golem'].includes(step.key))).toBe(true);
    expect(tight.context).toContain('Iron Warden (Creatures)');
  });

  test('what two people present both know is written once', async () => {
    const system = new NarrativeStateSystem(db);
    system.createEvent({
      workspaceId: WORKSPACE, originId: 'turn-1', interpreterId: 'model', allowedEntityIds: new Set(['elias', 'tess', 'guild']), storyMinute: null,
      event: {
        type: 'revelation', description: 'Elias and Tess learn the guild code.', excerpt: 'The code is Dawnfall.', participantIds: ['elias', 'tess'], confidence: 0.98,
        operations: [
          { type: 'knowledge', subjectId: 'elias', proposition: { subjectId: 'guild', predicate: 'gate-code', object: 'Dawnfall' }, category: 'capability', acquisition: 'witness', confidence: 0.98 },
          { type: 'knowledge', subjectId: 'tess', proposition: { subjectId: 'guild', predicate: 'gate-code', object: 'Dawnfall' }, category: 'capability', acquisition: 'witness', confidence: 0.98 }
        ]
      }
    });
    const result = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'We walk to the Harbor Guild.', lastReply: '',
      scene: { ...scene, participantIds: ['elias', 'tess'] }, ceiling: 20000, estimateTokens: estimate, source
    });
    const lines = result.context.split('\n').filter(line => line.includes('Dawnfall'));
    expect(lines).toHaveLength(1);
    expect(result.context).toContain('Known to Everyone present:');
  });

  test('a skill the brief asks for comes as a rule, with who in the scene has it', async () => {
    const skills = new RoleplaySkills(db);
    skills.saveSettings(WORKSPACE, { enabled: true, config: { policy: 'automatic' } });
    const smithing = skills.saveSkill(WORKSPACE, { name: 'Smithing', description: 'Working metal at the forge.' });
    const memory = skills.saveSkill(WORKSPACE, { name: 'Memory Forging', description: 'Binding an echo into a receptive metal.', parentId: smithing.id });
    skills.setEntitySkill(WORKSPACE, 'elias', memory.id, 0);
    const result = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'Can we keep the bread fresh for the road?', lastReply: '',
      scene, ceiling: 20000, estimateTokens: estimate, source,
      brief: { needs: [{ kind: 'rule', label: 'how a piece gains a history', entities: ['Memory Forging'] }] }
    });
    expect(result.context).toContain('Memory Forging (skill, under Smithing): Binding an echo into a receptive metal.');
    expect(result.context).toContain('In the scene: Elias: Novice.');
    expect(result.report.needs).toEqual([expect.objectContaining({ kind: 'rule', items: 1, met: true })]);
  });

  test('the chat archive answers an open question only with passages about it', async () => {
    const result = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'Can we keep the bread fresh for the road?', lastReply: '',
      scene, ceiling: 20000, estimateTokens: estimate, source,
      brief: { needs: [{ kind: 'open', label: 'keeping bread on a journey', query: 'ways to keep bread fresh on a long road' }] },
      searchArchive: async () => [
        { id: 'a1', source: 'Chat Archive', text: 'She knows the story of Hall 7. Of course she does.' },
        { id: 'a2', source: 'Chat Archive', text: 'Repair benches, armour pieces and polishing cloths.' },
        { id: 'a3', source: 'Chat Archive', text: 'Tomas said bread wrapped in waxed cloth keeps fresh on the road for a week.' }
      ]
    });
    expect(result.context).toContain('waxed cloth keeps fresh');
    expect(result.context).not.toContain('Hall 7');
    expect(result.context).not.toContain('polishing cloths');
  });

  test('without a planner the turn is searched by its own words, and outside Roleplay the documents too', async () => {
    const searched: string[] = [];
    const result = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'standard', request: 'What did the harbor masters decide about the tolls?', lastReply: '',
      ceiling: 20000, estimateTokens: estimate, source,
      searchDocuments: async need => { searched.push(String(need.query)); return [{ id: 'd1', source: 'Harbor charter', text: 'The harbor masters doubled the tolls after the storm.' }]; }
    });
    expect(searched).toContain('What did the harbor masters decide about the tolls?');
    expect(result.context).toContain('The harbor masters doubled the tolls after the storm.');
    expect(result.report.needs.map(need => need.source)).toEqual(expect.arrayContaining(['message']));
  });

  test('a name in what the search brought comes along as a card', async () => {
    const result = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'roleplay', request: 'Where did the stolen crates go?', lastReply: '',
      scene, ceiling: 20000, estimateTokens: estimate, source,
      brief: { needs: [{ kind: 'open', label: 'the stolen crates', query: 'stolen crates went where' }] },
      searchArchive: async () => [{ id: 'a1', source: 'Chat Archive', text: 'The stolen crates went to the Harbor Guild warehouse at night.' }]
    });
    expect(result.context).toContain('[Named in what came up]');
    expect(result.context).toContain('Harbor Guild (Factions)');
  });

  test('outside Roleplay the context is the request\'s, with no scene', async () => {
    const result = await assembleContext({
      db, workspaceId: WORKSPACE, mode: 'standard', request: 'Describe the Harbor Guild for chapter two.', lastReply: '',
      ceiling: 20000, estimateTokens: estimate, source
    });
    expect(result.context).not.toContain('--- SCENE ---');
    expect(result.context).toContain('--- FOR THIS REQUEST ---');
    expect(result.context).toContain('Merchants who run the docks.');
  });
});

describe('Reading the planner\'s brief', () => {
  const entities = [
    { id: 'a', type: 'Characters', canonicalName: 'Velmont', aliases: [], lore: null, data: null, status: 'confirmed' },
    { id: 'b1', type: 'Locations', canonicalName: 'Forge', aliases: [], lore: null, data: null, status: 'confirmed' },
    { id: 'b2', type: 'Items', canonicalName: 'Forge', aliases: [], lore: null, data: null, status: 'confirmed' }
  ];
  const context = (request: string) => ({ mode: 'roleplay' as const, request, names: new NameIndex(entities), presentIds: new Set<string>(), inHandIds: new Set<string>() });

  test('names resolve to ids, an unknown name becomes an open question, a kind of the other mode is dropped', () => {
    const needs = parseBrief({ needs: [
      { kind: 'entity', label: 'Velmont', entities: ['velmont'] },
      { kind: 'entity', label: 'the ghost', entities: ['The Pale One'] },
      { kind: 'chronology', label: 'later', entities: ['Velmont'] }
    ] }, context('Velmont waits.'));
    expect(needs.map(need => [need.kind, need.entityIds])).toEqual([['entity', ['a']], ['open', []]]);
    expect(needs[1].query).toBe('The Pale One');
  });

  test('a rule named only in the label is found by its name, asked once, and a rule found nowhere is a question', () => {
    const rules = [...entities, { id: 'r', type: 'System', canonicalName: 'Spells', aliases: ['spell'], lore: null, data: null, status: 'confirmed' }];
    const ctx = { ...context('The spell does not hold.'), names: new NameIndex(rules) };
    const brief = parseBrief({ needs: [
      { kind: 'rule', label: 'how a spell works on wards', use: 'acts' },
      { kind: 'rule', label: 'whether rain weakens a spell', use: 'acts' },
      { kind: 'rule', label: 'herbs the healer keeps' }
    ] }, ctx);
    expect(brief.map(need => [need.kind, need.entityIds])).toEqual([['rule', ['r']], ['open', []]]);
    expect(brief[1].query).toBe('herbs the healer keeps');
    const merged = mergeNeeds(namedNeeds(ctx), brief);
    expect(merged.filter(need => need.entityIds.includes('r'))).toEqual([expect.objectContaining({ kind: 'rule', use: 'acts', source: 'brief' })]);
  });

  test('skills are rules: named by the brief, in its label, or in the turn by someone who has them', () => {
    const skills: SkillRef[] = [
      { id: 's1', name: 'Memory Forging', description: '', parentId: null },
      { id: 's2', name: 'Appraisal', description: '', parentId: null }
    ];
    const ctx = { ...context('I try appraisal on it.'), skills, heldSkillIds: new Set(['s2']) };
    const brief = parseBrief({ needs: [
      { kind: 'entity', label: 'the skill', entities: ['Memory Forging'] },
      { kind: 'rule', label: 'what appraisal reads' }
    ] }, ctx);
    expect(brief.map(need => [need.kind, need.skillIds])).toEqual([['rule', ['s1']], ['rule', ['s2']]]);
    expect(namedNeeds(ctx).map(need => need.skillIds)).toEqual([['s2']]);
    expect(namedNeeds({ ...ctx, heldSkillIds: new Set<string>() })).toEqual([]);
    expect(mergeNeeds(namedNeeds(ctx), brief)).toHaveLength(2);
  });

  test('a name is found by a distinctive part of it, in the brief or written as a proper noun', () => {
    const rows = [
      ...entities,
      { id: 'ore', type: 'Items', canonicalName: 'Emberstone Ore', aliases: [], lore: null, data: null, status: 'confirmed' },
      { id: 'fangs', type: 'Items', canonicalName: 'Twin Blades of the Beacon', aliases: [], lore: null, data: null, status: 'confirmed' },
      { id: 'forge-event', type: 'Events', canonicalName: 'The Forging of the Twin Blades', aliases: [], lore: null, data: null, status: 'confirmed' }
    ];
    const index = new NameIndex(rows);
    expect(index.resolve('Emberstone').map(entity => entity.id)).toEqual(['ore']);
    expect(index.resolve('Twin Blades of the Beacon').map(entity => entity.id)).toEqual(['fangs']);
    // "Twin Blades" is part of two names, so it names neither.
    expect(index.resolve('Twin Blades')).toEqual([]);
    expect(index.partialMentions('We used Emberstone at the forge.').map(match => match.entityId)).toEqual(['ore']);
    expect(index.partialMentions('we used emberstone at the forge').map(match => match.entityId)).toEqual(['ore']);
    expect(index.partialMentions('the beacon went dark early')).toEqual([]);
  });

  describe('names in other languages', () => {
    const rows = [
      ...entities,
      { id: 'sword', type: 'Items', canonicalName: 'Épée de Cendrelune', aliases: [], lore: null, data: null, status: 'confirmed' },
      { id: 'smithy', type: 'Locations', canonicalName: 'Schmiede von Eisenhain', aliases: [], lore: null, data: null, status: 'confirmed' },
      { id: 'blade', type: 'Items', canonicalName: '月影の剣', aliases: ['Tsukikage'], lore: null, data: null, status: 'confirmed' },
      { id: 'es-rule', type: 'System', canonicalName: 'Habilidades', aliases: [], lore: null, data: null, status: 'confirmed' },
      { id: 'de-rule', type: 'System', canonicalName: 'Fähigkeiten', aliases: [], lore: null, data: null, status: 'confirmed' }
    ];
    const index = new NameIndex(rows);
    const ruleIds = (label: string) => parseBrief({ needs: [{ kind: 'rule', label }] }, { ...context(label), names: index }).map(need => need.entityIds);

    test('French: a name resolves without its accents', () => {
      expect(index.resolve('epee de cendrelune').map(entity => entity.id)).toEqual(['sword']);
    });
    test('French: a distinctive part written as a proper noun', () => {
      expect(index.partialMentions('Elle a forgé Cendrelune hier.').map(match => match.entityId)).toEqual(['sword']);
    });
    test('German: a distinctive part written as a proper noun', () => {
      expect(index.partialMentions('Wir gehen nach Eisenhain.').map(match => match.entityId)).toEqual(['smithy']);
    });
    test('Japanese: a name in another script resolves', () => {
      expect(index.resolve('月影の剣').map(entity => entity.id)).toEqual(['blade']);
      expect(index.resolve('tsukikage').map(entity => entity.id)).toEqual(['blade']);
    });
    test('Spanish: a rule named in the singular or the plural', () => {
      expect(ruleIds('cómo funciona una habilidad')).toEqual([['es-rule']]);
      expect(ruleIds('cómo funcionan las habilidades')).toEqual([['es-rule']]);
    });
    test('German: a rule named in the singular or the plural', () => {
      expect(ruleIds('wie eine Fähigkeit wirkt')).toEqual([['de-rule']]);
      expect(ruleIds('wie die Fähigkeiten wirken')).toEqual([['de-rule']]);
    });
    test('French and English: a rule named in the singular or the plural', () => {
      const spells = new NameIndex([...entities, { id: 'r', type: 'System', canonicalName: 'Sortilèges', aliases: ['Spells'], lore: null, data: null, status: 'confirmed' }]);
      const ids = (label: string) => parseBrief({ needs: [{ kind: 'rule', label }] }, { ...context(label), names: spells }).map(need => need.entityIds);
      expect(ids('comment marche ce sortilège')).toEqual([['r']]);
      expect(ids('how a spell works')).toEqual([['r']]);
    });
  });

  test('the planner sees what the Worldbuild links to the names, and the profile search guidance', () => {
    const view = {
      nameOf: (id: string) => ({ ilsa: 'Ilsa', fangs: 'Twin Blades of the Beacon', corin: 'Corin' } as Record<string, string>)[id],
      entity: (id: string) => ({ fangs: { id: 'fangs', type: 'Items', canonicalName: 'Twin Blades of the Beacon' }, corin: { id: 'corin', type: 'Characters', canonicalName: 'Corin' } } as Record<string, unknown>)[id],
      links: (id: string) => id === 'ilsa' ? [{ relType: 'owned_by', label: null, otherId: 'fangs', direction: 'to' }, { relType: 'friend_of', label: null, otherId: 'corin', direction: 'from' }] : []
    } as never;
    const linked = linkedNames(view, { mentionedIds: ['ilsa'], sceneIds: ['corin'] });
    expect(linked).toEqual(['Twin Blades of the Beacon (Items, owned by Ilsa)']);
    const prompt = briefPrompt({ mode: 'roleplay', request: "Ilsa's daggers", lastReply: '', coreNames: ['Corin'], mentioned: ['Ilsa'], documents: [], linked, guidance: 'Look for items by their owner.' });
    expect(prompt.prompt).toContain('Linked to the names above: Twin Blades of the Beacon (Items, owned by Ilsa)');
    expect(prompt.systemPrompt).toContain('Look for items by their owner.');
  });

  test('the names floor and the brief join without repeating an entity, and acting wins', () => {
    const ctx = context('Velmont waits.');
    const merged = mergeNeeds(namedNeeds(ctx), parseBrief({ needs: [{ kind: 'entity', label: 'Velmont', entities: ['Velmont'], use: 'acts' }] }, ctx));
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ kind: 'entity', use: 'acts', entityIds: ['a'] });
  });
});
