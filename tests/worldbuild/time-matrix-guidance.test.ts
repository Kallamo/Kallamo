import { describe, expect, test } from 'vitest';

const { DEFAULT_TIME_MATRIX, normalizeTimeMatrix } = require('../../src/main/features/worldbuild/calendar-service.js');

const guidanceOf = (matrix: any, id: string) => matrix.categories.find((category: any) => category.id === id).guidance;
const defaultGuidance = (id: string) => guidanceOf(DEFAULT_TIME_MATRIX, id);

describe('action guidance', () => {
  test('the defaults describe actions, never journeys', () => {
    for (const category of DEFAULT_TIME_MATRIX.categories) {
      expect(category.guidance).not.toMatch(/travel|walking|district/i);
    }
  });

  test('an old default text gives way to the new one', () => {
    const saved = {
      categories: [
        { id: 'local', guidance: 'Walking within the same district, patching wounds, and careful room inspections.' },
        { id: 'macro', guidance: 'Blacksmithing, deep study, resting, and inter-city travel. Use explicit narrative duration whenever available.' }
      ]
    };
    const matrix = normalizeTimeMatrix(saved);
    expect(guidanceOf(matrix, 'local')).toBe(defaultGuidance('local'));
    expect(guidanceOf(matrix, 'macro')).toBe(defaultGuidance('macro'));
  });

  test('guidance the writer changed is kept', () => {
    const written = 'Walking within the same district, patching wounds, and a cup of tea.';
    const matrix = normalizeTimeMatrix({ categories: [{ id: 'local', guidance: written }] });
    expect(guidanceOf(matrix, 'local')).toBe(written);
  });
});

describe('category ladder', () => {
  test('the defaults run without gaps or overlaps', () => {
    const [first, ...rest] = DEFAULT_TIME_MATRIX.categories.filter((category: any) => category.id !== 'timeskip');
    let previous = first;
    for (const category of rest) {
      expect(category.minimumMinutes).toBe(previous.maximumMinutes);
      previous = category;
    }
  });

  test('a category on the first default takes the new name and range', () => {
    const matrix = normalizeTimeMatrix({
      categories: [
        { id: 'local', name: 'Local', minimumMinutes: 10, maximumMinutes: 15 },
        { id: 'transit', name: 'Transit', minimumMinutes: 30, maximumMinutes: 60 },
        { id: 'macro', name: 'Macro', minimumMinutes: 60, maximumMinutes: 480 }
      ]
    });
    expect(matrix.categories.map((category: any) => [category.name, category.minimumMinutes, category.maximumMinutes])).toEqual([
      ['Instant', 1, 5], ['Brief', 5, 20], ['Short', 20, 90], ['Long', 90, 480], ['Timeskip', 1440, 525600]
    ]);
  });

  test('a name or range the writer changed stays', () => {
    const matrix = normalizeTimeMatrix({
      categories: [
        { id: 'transit', name: 'Errands', minimumMinutes: 30, maximumMinutes: 45 },
        { id: 'macro', name: 'Macro', minimumMinutes: 120, maximumMinutes: 480 }
      ]
    });
    const [, , transit, macro] = matrix.categories;
    expect([transit.name, transit.minimumMinutes, transit.maximumMinutes]).toEqual(['Errands', 30, 45]);
    expect([macro.name, macro.minimumMinutes, macro.maximumMinutes]).toEqual(['Long', 120, 480]);
  });
});
