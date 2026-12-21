import { describe, expect, test } from 'vitest';
import { extractNarrativeSignals } from '../../src/main/features/narrative/narrative-state-routing.js';

const mentioned = (narrativeResponse: string, entities: unknown[]) =>
  extractNarrativeSignals({ userMessage: '', narrativeResponse, entities }).mentionedEntityIds;

describe('entity mentions', () => {
  const group = { id: 'group', type: 'Factions', canonicalName: 'Threshold', aliases: [] };

  test('a one-word name that is also a common word only counts written as the name', () => {
    expect(mentioned('Something steps across the twenty-meter threshold.', [group])).toEqual([]);
    expect(mentioned('Word reached Threshold before dawn.', [group])).toEqual(['group']);
  });

  test('one-word aliases follow the same rule', () => {
    const scout = { id: 'scout', type: 'Characters', canonicalName: 'Wren Hale', aliases: ['Hope'] };
    expect(mentioned('There was no hope left in the room.', [scout])).toEqual([]);
    expect(mentioned('Hope waved from the gate.', [scout])).toEqual(['scout']);
  });

  test('longer names and accents still match regardless of case', () => {
    const keeper = { id: 'keeper', type: 'Characters', canonicalName: 'Old Keeper', aliases: ['Zoë'] };
    expect(mentioned('the old keeper lit the lamp.', [keeper])).toEqual(['keeper']);
    expect(mentioned('Zoe climbed the stairs.', [keeper])).toEqual(['keeper']);
  });

  test('a name stored in lower case matches in any case', () => {
    const tool = { id: 'tool', type: 'Items', canonicalName: 'lantern', aliases: [] };
    expect(mentioned('The Lantern swung.', [tool])).toEqual(['tool']);
  });
});
