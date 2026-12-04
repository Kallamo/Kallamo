import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { shouldRunPlanner, turnAddedNothing, entityMentionIds } = require('../src/main/features/knowledge/agent-planner.js');

const dialogue = "— A historian. That's a new one? Usually it's a merchant, a sellsword or someone who won't say what brings them here.";

describe('the planner gate', () => {
  test('outside a roleplay, a question or a long message is researched', () => {
    expect(shouldRunPlanner(dialogue).plan).toBe(true);
    expect(shouldRunPlanner('ok').plan).toBe(false);
  });

  test('in a roleplay, dialogue that stays inside the scene is not researched', () => {
    const decision = shouldRunPlanner(dialogue, { entityMentions: 1, scene: { outside: [], bystanders: [] } });
    expect(decision).toMatchObject({ plan: false });
    expect(decision.reason).toContain('inside the scene');
  });

  test('in a roleplay, naming something outside the scene or someone nearby is researched, and the reason says what', () => {
    const outside = shouldRunPlanner(dialogue, { entityMentions: 1, scene: { outside: ['Harvest Festival'], bystanders: [] } });
    expect(outside.reason).toBe('names outside the scene: Harvest Festival');
    const nearby = shouldRunPlanner(dialogue, { entityMentions: 1, scene: { outside: [], bystanders: ['Dorran'] } });
    expect(nearby.reason).toContain('nearby');
    expect(nearby.reason).toContain('Dorran');
  });

  test('the override still forces research in a roleplay', () => {
    expect(shouldRunPlanner(dialogue, { force: true, scene: { outside: [], bystanders: [] } }).plan).toBe(true);
  });
});

describe('names the gate recognizes', () => {
  const entities = [
    { id: 'festival', type: 'Events', canonicalName: 'Harvest Festival', aliases: ['Festival'] },
    { id: 'order', type: 'Factions', canonicalName: 'Order', aliases: [] }
  ];

  test('an event named as a common noun counts when its type is case-free', () => {
    const text = 'Nem se comparava a quantidade de ontem do festival.';
    expect([...entityMentionIds(text, entities)]).toEqual([]);
    expect([...entityMentionIds(text, entities, { caseFreeTypes: new Set(['Events']) })]).toEqual(['festival']);
  });

  test('other types keep requiring the registered casing', () => {
    const text = 'Ela deu uma order ao festival.';
    expect([...entityMentionIds(text, entities, { caseFreeTypes: new Set(['Events']) })]).toEqual(['festival']);
  });
});

describe('finishing a research loop', () => {
  test('a turn that found only what was already gathered ends the loop', () => {
    expect(turnAddedNothing({ newItems: 0, calls: [
      { tool: 'lookup_entity', status: 'in-context', hits: 0 },
      { tool: 'search_kb', status: 'repeat', hits: 3 },
      { tool: 'search_memories', status: 'ran', hits: 2 }
    ] })).toBe(true);
  });

  test('a turn that added something, or whose search came back empty, keeps going', () => {
    expect(turnAddedNothing({ newItems: 2, calls: [{ tool: 'lookup_entity', status: 'ran', hits: 1 }] })).toBe(false);
    expect(turnAddedNothing({ newItems: 0, calls: [{ tool: 'search_kb', status: 'ran', hits: 0 }] })).toBe(false);
    expect(turnAddedNothing({ newItems: 0, calls: [{ tool: 'search_kb', status: 'known-empty', hits: 0 }] })).toBe(false);
    expect(turnAddedNothing({ newItems: 0, calls: [] })).toBe(false);
  });
});
