import { describe, expect, test } from 'vitest';
import { firstFillFields, inventedFieldKeys, isWrittenWhole, newSheetFields } from '../../src/main/features/worldbuild/first-fill.js';
import { buildNewSheetSchema } from '../../src/main/features/worldbuild/entity-update-schema.js';
import { describeNewSheet } from '../../src/renderer/features/chat/diagnostic-format.js';
import Ajv from 'ajv';

const field = (id: string, key: string, extra: Record<string, unknown> = {}) => ({ id, key, label: key, aiAccess: 'read-write', ...extra });

describe('What a new sheet is filled with at once', () => {
  test('a character gets its identity: status, gender and age, and the fields placed in identity or nowhere', () => {
    const fields = firstFillFields(
      { type: 'Characters', data: {} },
      {
        allowedNative: ['status', 'gender', 'age', 'appearance', 'personality'],
        customDefinitions: [field('f1', 'insightful'), field('f2', 'voice'), field('f3', 'title')],
        layout: { fieldSections: { f1: 'identity', f2: 'personality' } }
      }
    );
    expect(fields.native).toEqual(['status', 'gender', 'age']);
    expect(fields.custom.map(item => item.key)).toEqual(['insightful', 'title']);
  });

  test('what the sheet already holds is not asked again; an unknown state and a default value are', () => {
    const fields = firstFillFields(
      { type: 'Characters', data: { status: 'unknown', gender: 'Female', customFields: { insightful: 'no', rank: 'Captain' } } },
      {
        allowedNative: ['status', 'gender', 'age'],
        customDefinitions: [field('f1', 'insightful', { hasDefault: true, defaultValue: 'no' }), field('f2', 'rank')]
      }
    );
    expect(fields.native).toEqual(['status', 'age']);
    expect(fields.custom.map(item => item.key)).toEqual(['insightful']);
  });

  test('an item gets its details but never its description, and a field the AI may not write stays out', () => {
    const fields = firstFillFields(
      { type: 'Items', data: {} },
      {
        allowedNative: ['itemType', 'abundance', 'description'],
        customDefinitions: [field('f1', 'rarity'), field('f2', 'secret', { aiAccess: 'read-only' })],
        layout: { fieldSections: { f1: 'details', f2: 'details' } }
      }
    );
    expect(fields.native).toEqual(['itemType', 'abundance']);
    expect(fields.custom.map(item => item.key)).toEqual(['rarity']);
  });

  test('a species gets its details, a faction only the fields placed with its description, a system nothing', () => {
    expect(firstFillFields({ type: 'Creatures', data: { scope: 'group' } }, { allowedNative: ['nature', 'abundance', 'threat', 'abilities', 'appearance'] }).native)
      .toEqual(['nature', 'abundance', 'threat', 'abilities']);
    const faction = firstFillFields({ type: 'Factions', data: {} }, {
      allowedNative: ['description'],
      customDefinitions: [field('f1', 'motto'), field('f2', 'seat')],
      layout: { fieldSections: { f1: 'desc', f2: 'lore' } }
    });
    expect(faction).toEqual({ native: [], custom: [expect.objectContaining({ key: 'motto' })] });
    expect(firstFillFields({ type: 'System', data: {} }, { allowedNative: ['content'] })).toEqual({ native: [], custom: [] });
  });

});

describe('A sheet written whole at birth', () => {
  test('a person, a single creature, an item and a place are written whole; a species and a faction are not', () => {
    expect(['Characters', 'Items', 'Locations'].every(type => isWrittenWhole({ type, data: {} }))).toBe(true);
    expect(isWrittenWhole({ type: 'Creatures', data: {} })).toBe(true);
    expect(isWrittenWhole({ type: 'Creatures', data: { scope: 'group' } })).toBe(false);
    expect(isWrittenWhole({ type: 'Factions', data: {} })).toBe(false);
  });

  test('every empty field is asked for, wherever it sits, and a field the AI may not write stays out', () => {
    const fields = newSheetFields(
      { type: 'Characters', data: { gender: 'Female', status: 'unknown' } },
      <any>{
        allowedNative: ['status', 'gender', 'age', 'appearance', 'personality'],
        customDefinitions: [field('f1', 'voice'), field('f2', 'secret', { aiAccess: 'hidden' }), field('f3', 'title')]
      }
    );
    expect(fields.native).toEqual(['status', 'age', 'appearance', 'personality']);
    expect(fields.custom.map(item => item.key)).toEqual(['voice', 'title']);
  });

  test('a made-up value stops counting as made up once the story changes it', () => {
    const data = {
      appearance: 'Broad shoulders, a grey beard.', age: '52',
      customFields: { title: 'Sergeant' },
      inventedAtCreation: { appearance: 'Broad shoulders, a grey beard.', age: '40', 'customFields.title': 'Sergeant' }
    };
    expect(inventedFieldKeys(data)).toEqual(['appearance', 'customFields.title']);
    expect(inventedFieldKeys({})).toEqual([]);
  });

  test('the answer says per field whether the scene showed it, and carries a profile only when asked', () => {
    const plain = new Ajv().compile(buildNewSheetSchema());
    const profiled = new Ajv().compile(buildNewSheetSchema({ profile: true }));
    const fields = [{ key: 'gender', source: 'shown', value: 'Female' }, { key: 'appearance', source: 'invented', value: 'Tall.' }];
    expect(plain({ fields })).toBe(true);
    expect(plain({ fields: [{ key: 'gender', source: 'guessed', value: 'Female' }] })).toBe(false);
    expect(profiled({ fields })).toBe(false);
    expect(profiled({ fields, profile: { level: 2, attributes: [{ name: 'Strength', value: 12 }], skills: [] } })).toBe(true);
  });

  test('Diagnostics tells what was shown, made up and left empty, and a failed call', () => {
    expect(describeNewSheet({ name: 'Guard', filled: ['gender'], invented: ['appearance'], absent: [], profile: 'level 2' }).map(part => part.text))
      .toEqual(['shown: gender', 'made up: appearance', 'starts at level 2']);
    expect(describeNewSheet({ name: 'Guard', filled: [], invented: [], absent: ['age'], error: 'timeout' }))
      .toEqual([{ text: 'left empty: age', warning: true }, { text: 'the call failed: timeout', warning: true }]);
  });
});
