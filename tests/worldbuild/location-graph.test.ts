import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  describeLocationChain,
  findReachableLocations,
  isNestedLocation,
  loadLocationChain,
  locationSizesOf,
  proposeLocationParent,
  travelStep,
  type LocationLink,
  type LocationSizes
} from '../../src/main/features/worldbuild/location-graph';
import {
  isInvertedNesting,
  locationSizeOf,
  normalizeLocationSize,
  presenceOrder
} from '../../src/shared/location-sizes';
import { openTestDatabase } from '../sqlite-test-database';

// world > continent > kingdom > city > district > tavern > cellar, plus a second city and a
// second kingdom so each band of the scale has a neighbour to travel to.
const inside = (fromId: string, toId: string): LocationLink => ({ fromId, toId, relType: 'inside' });
const LINKS: LocationLink[] = [
  inside('continent', 'world'),
  inside('kingdom', 'continent'),
  inside('rival-kingdom', 'continent'),
  inside('rival-city', 'rival-kingdom'),
  inside('city', 'kingdom'),
  inside('other-city', 'kingdom'),
  inside('district', 'city'),
  inside('docks', 'city'),
  inside('tavern', 'district'),
  inside('forge', 'district'),
  inside('pier', 'docks'),
  inside('cellar', 'tavern'),
  inside('cellar-shelf', 'cellar')
];
const SIZES: LocationSizes = new Map([
  ['world', 'region'], ['continent', 'region'], ['kingdom', 'region'], ['rival-kingdom', 'region'],
  ['city', 'area'], ['other-city', 'area'], ['rival-city', 'area'], ['district', 'area'], ['docks', 'area'],
  ['tavern', 'place'], ['forge', 'place'], ['pier', 'place'],
  ['cellar', 'place'], ['cellar-shelf', 'spot']
] as const);

describe('nested locations', () => {
  test('a location and anything above or below it are nested, at any depth', () => {
    expect(isNestedLocation('tavern', 'cellar-shelf', LINKS)).toBe(true);
    expect(isNestedLocation('cellar', 'city', LINKS)).toBe(true);
    expect(isNestedLocation('tavern', 'tavern', LINKS)).toBe(true);
  });

  test('neighbours under the same container are not', () => {
    expect(isNestedLocation('tavern', 'forge', LINKS)).toBe(false);
    expect(isNestedLocation('cellar', 'pier', LINKS)).toBe(false);
  });
});

describe('location sizes', () => {
  test('accept any casing and reject anything outside the scale', () => {
    expect(normalizeLocationSize(' Area ')).toBe('area');
    expect(normalizeLocationSize('settlement')).toBeNull();
    expect(normalizeLocationSize(3)).toBeNull();
  });

  test('read from an entity, its data blob, or stored JSON text', () => {
    expect(locationSizeOf({ data: { size: 'spot' } })).toBe('spot');
    expect(locationSizeOf({ data: '{"size":"region"}' })).toBe('region');
    expect(locationSizeOf({ data: 'not json' })).toBeNull();
    expect(locationSizeOf(null)).toBeNull();
  });

  test('flag a larger place inside a smaller one, never an unknown size', () => {
    expect(isInvertedNesting('region', 'place')).toBe(true);
    expect(isInvertedNesting('area', 'area')).toBe(false);
    expect(isInvertedNesting('region', null)).toBe(false);
  });

  test('order presence pickers with places first and containers last', () => {
    const order = ['region', null, 'spot', 'area', 'place'].sort((a, b) => presenceOrder(a) - presenceOrder(b));
    expect(order).toEqual(['place', 'spot', null, 'area', 'region']);
  });
});

describe('reachability', () => {
  test('a sized world reaches the whole region around the scene, however deep the scene sits', () => {
    const fromShelf = findReachableLocations('cellar-shelf', LINKS, { sizes: SIZES });
    const fromCity = findReachableLocations('city', LINKS, { sizes: SIZES });

    for (const reachable of [fromShelf, fromCity]) {
      expect(reachable.has('other-city')).toBe(true);
      expect(reachable.has('pier')).toBe(true);
      expect(reachable.has('rival-city')).toBe(false);
    }
  });

  test('an unsized world keeps the four-level climb', () => {
    const reachable = findReachableLocations('cellar-shelf', LINKS);

    expect(reachable.has('pier')).toBe(true);
    expect(reachable.has('other-city')).toBe(false);
  });

  test('never offers the world root as a destination', () => {
    expect(findReachableLocations('kingdom', LINKS, { sizes: SIZES }).has('world')).toBe(false);
  });

  test('a region at the root of the map still reaches every place inside it', () => {
    const links = [inside('shopping-district', 'island'), inside('pier', 'island'), inside('arcade', 'shopping-district')];
    const sizes: LocationSizes = new Map([['island', 'region'], ['shopping-district', 'area'], ['pier', 'place'], ['arcade', 'place']] as const);
    const reachable = findReachableLocations('pier', links, { sizes });

    expect(reachable.has('shopping-district')).toBe(true);
    expect(reachable.has('arcade')).toBe(true);
    expect(reachable.has('island')).toBe(false);
  });

  test('a far place the turn names is reachable, and one it does not name is not', () => {
    expect(findReachableLocations('cellar-shelf', LINKS, { sizes: SIZES, named: ['rival-city'] }).has('rival-city')).toBe(true);
    expect(findReachableLocations('cellar-shelf', LINKS, { sizes: SIZES, named: [] }).has('rival-city')).toBe(false);
  });
});

describe('travel step', () => {
  test('a direct link decides before sizes', () => {
    expect(travelStep('cellar', 'tavern', LINKS, SIZES)).toBe('inside-place');
    expect(travelStep('tavern', 'pier', [...LINKS, { fromId: 'tavern', toId: 'pier', relType: 'adjacent_to' }], SIZES)).toBe('between-places');
  });

  test('the smallest shared container sets the step', () => {
    expect(travelStep('cellar-shelf', 'tavern', LINKS, SIZES)).toBe('inside-place');
    expect(travelStep('tavern', 'forge', LINKS, SIZES)).toBe('between-places');
    expect(travelStep('tavern', 'pier', LINKS, SIZES)).toBe('across-area');
    expect(travelStep('tavern', 'other-city', LINKS, SIZES)).toBe('between-areas');
    expect(travelStep('tavern', 'rival-city', LINKS, SIZES)).toBe('between-regions');
  });

  test('two locations nothing holds in common are between regions', () => {
    const sizes: LocationSizes = new Map([['north-inn', 'place'], ['south-inn', 'place']]);
    expect(travelStep('north-inn', 'south-inn', [], sizes)).toBe('between-regions');
  });

  test('rooms of one place are a short walk, rooms of different places never are', () => {
    const links = [...LINKS, inside('kitchen', 'tavern'), inside('stable', 'tavern'), inside('anvil-room', 'forge')];
    const sizes: LocationSizes = new Map([...SIZES, ['kitchen', 'spot'], ['stable', 'spot'], ['anvil-room', 'spot']]);

    expect(travelStep('kitchen', 'stable', links, sizes)).toBe('inside-place');
    expect(travelStep('kitchen', 'anvil-room', links, sizes)).toBe('between-places');
    expect(travelStep('kitchen', 'pier', links, sizes)).toBe('across-area');
  });

  test('a link beside the hierarchy can shorten a trip but never lengthen one', () => {
    const links = [...LINKS, inside('kitchen', 'tavern'), inside('stable', 'tavern'), { fromId: 'kitchen', toId: 'stable', relType: 'connected_to' }];
    const sizes: LocationSizes = new Map([...SIZES, ['kitchen', 'spot'], ['stable', 'spot']]);

    expect(travelStep('kitchen', 'stable', links, sizes)).toBe('inside-place');
    expect(travelStep('tavern', 'other-city', [...LINKS, { fromId: 'tavern', toId: 'other-city', relType: 'connected_to' }], SIZES)).toBe('between-places');
  });

  test('a container with no size takes one from what it holds; an end with no size leaves the trip to the narrator', () => {
    const links = [...LINKS, inside('house', 'district'), inside('hall', 'house'), inside('attic', 'house')];
    const sizes: LocationSizes = new Map([...SIZES, ['hall', 'spot'], ['attic', 'spot']]);

    expect(travelStep('hall', 'attic', links, sizes)).toBe('inside-place');
    expect(travelStep('hall', 'forge', links, sizes)).toBe('between-places');
    const bare = [...LINKS, inside('shed', 'district'), inside('loft', 'district')];
    expect(travelStep('shed', 'loft', bare, SIZES)).toBeNull();
    expect(travelStep('shed', 'tavern', bare, SIZES)).toBeNull();
  });

  test('without sizes, or without a move, there is no step', () => {
    expect(travelStep('tavern', 'forge', LINKS)).toBeNull();
    expect(travelStep('tavern', 'tavern', LINKS, SIZES)).toBeNull();
    expect(travelStep(null, 'tavern', LINKS, SIZES)).toBeNull();
  });
});

describe('container for a new place', () => {
  const chain = [
    { id: 'tavern', size: 'place' as const },
    { id: 'district', size: 'area' as const },
    { id: 'kingdom', size: 'region' as const }
  ];

  test('is the first container strictly larger than the new place', () => {
    expect(proposeLocationParent('spot', chain)).toBe('tavern');
    expect(proposeLocationParent('place', chain)).toBe('district');
    expect(proposeLocationParent('area', chain)).toBe('kingdom');
    expect(proposeLocationParent('region', chain)).toBeNull();
  });

  test('falls back to the scene for an unknown size, and holds a spot in an unsized scene', () => {
    expect(proposeLocationParent(undefined, chain)).toBe('tavern');
    expect(proposeLocationParent('spot', [{ id: 'room', size: null }])).toBe('room');
    expect(proposeLocationParent('place', [{ id: 'room', size: null }])).toBeNull();
    expect(proposeLocationParent('spot', [])).toBeNull();
  });
});

describe('location chain', () => {
  let directory: string;
  let db: Database.Database;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'kallamo-location-chain-'));
    db = openTestDatabase(join(directory, 'chain.db'));
    db.exec(`
      CREATE TABLE entities (id TEXT PRIMARY KEY, workspaceId TEXT, type TEXT, canonicalName TEXT, data TEXT, status TEXT);
      CREATE TABLE entity_links (id TEXT PRIMARY KEY, workspaceId TEXT, fromId TEXT, relType TEXT, toId TEXT, createdAt INTEGER);
    `);
    const entity = db.prepare(`INSERT INTO entities VALUES (?, 'ws', 'Locations', ?, ?, ?)`);
    entity.run('tavern', 'Crow Tavern', '{"size":"place"}', 'confirmed');
    entity.run('city', 'Porto Velho', '{"size":"area"}', 'confirmed');
    entity.run('realm', 'Norvania', '{}', 'confirmed');
    entity.run('draft', 'Draft Realm', '{"size":"region"}', 'proposed');
    const link = db.prepare(`INSERT INTO entity_links VALUES (?, 'ws', ?, 'inside', ?, 1)`);
    link.run('a', 'tavern', 'city');
    link.run('b', 'city', 'realm');
    link.run('c', 'realm', 'draft');
  });

  afterEach(() => {
    db?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  test('climbs confirmed containers and stops at a proposed one', () => {
    const chain = loadLocationChain(db, 'ws', 'tavern');

    expect(chain.map(node => node.id)).toEqual(['tavern', 'city', 'realm']);
    expect(describeLocationChain(chain)).toBe('Crow Tavern (place), within Porto Velho (area), within Norvania');
  });

  test('survives a containment loop', () => {
    db.prepare(`INSERT INTO entity_links VALUES ('loop', 'ws', 'realm', 'inside', 'tavern', 2)`).run();
    db.prepare(`DELETE FROM entity_links WHERE id = 'c'`).run();

    expect(loadLocationChain(db, 'ws', 'tavern').map(node => node.id)).toEqual(['tavern', 'city', 'realm']);
  });

  test('reads sizes off stored rows', () => {
    const rows = db.prepare('SELECT id, type, data FROM entities').all() as Array<{ id: string; type: string; data: string }>;
    expect(locationSizesOf(rows).get('city')).toBe('area');
  });
});
