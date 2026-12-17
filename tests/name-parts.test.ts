import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { entitiesNamedInPart } = require('../src/main/features/world-index/name-parts');

const entities = [
  { id: 'selka', type: 'Characters', canonicalName: 'Selka Venn', aliases: [] },
  { id: 'oren', type: 'Characters', canonicalName: 'Oren Venn', aliases: ['Old Oren'] },
  { id: 'manor', type: 'Locations', canonicalName: 'Venn Manor', aliases: [] },
  { id: 'selkara', type: 'Characters', canonicalName: 'Selkara', aliases: [] }
];
const ids = (name: string, type = 'Characters') => entitiesNamedInPart(name, type, entities).map((entity: { id: string }) => entity.id);

describe('a name that is part of a longer one', () => {
  test('finds the one entity whose name holds it as a whole word, also without accents or case', () => {
    expect(ids('Selka')).toEqual(['selka']);
    expect(ids('sélka')).toEqual(['selka']);
    expect(ids('Oren')).toEqual(['oren']);
  });

  test('finds every owner when the part is shared, and only of the same type', () => {
    expect(ids('Venn')).toEqual(['selka', 'oren']);
    expect(ids('Venn', 'Locations')).toEqual(['manor']);
  });

  test('a piece of a word, the full name or words out of order are not a part', () => {
    expect(ids('Sel')).toEqual([]);
    expect(ids('Selka Venn')).toEqual([]);
    expect(ids('Venn Selka')).toEqual([]);
  });
});
