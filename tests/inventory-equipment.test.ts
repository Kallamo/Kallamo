import { describe, expect, test } from 'vitest';

const { isUnchangedEquipment, repairUniquePickup, keepRejectedObjects } = require('../src/main/features/narrative/inventory-equipment');

const inventory = [
  { itemId: 'sword', holderId: 'hero', equipped: true },
  { itemId: 'shield', holderId: 'hero', equipped: false },
];

describe('isUnchangedEquipment', () => {
  test('drops an equip that restates the current state', () => {
    expect(isUnchangedEquipment({ itemId: 'sword', holderId: 'hero', equipped: true }, inventory)).toBe(true);
    expect(isUnchangedEquipment({ itemId: 'shield', holderId: 'hero', equipped: false }, inventory)).toBe(true);
  });

  test('keeps a real equip or unequip', () => {
    expect(isUnchangedEquipment({ itemId: 'sword', holderId: 'hero', equipped: false }, inventory)).toBe(false);
    expect(isUnchangedEquipment({ itemId: 'shield', holderId: 'hero', equipped: true }, inventory)).toBe(false);
  });

  test('keeps transfers and items the holder does not carry', () => {
    expect(isUnchangedEquipment({ itemId: 'sword', fromHolderId: 'hero', toHolderId: 'ally', holderId: 'hero', equipped: true }, inventory)).toBe(false);
    expect(isUnchangedEquipment({ itemId: 'sword', holderId: 'ally', equipped: true }, inventory)).toBe(false);
    expect(isUnchangedEquipment({ itemId: 'sword', holderId: 'hero' }, inventory)).toBe(false);
  });
});

describe('repairUniquePickup', () => {
  const floor = [
    { itemId: 'dress', nature: 'unique', locationId: 'bedroom' },
    { itemId: 'coins', nature: 'type', locationId: 'bedroom' },
  ];

  test('reads the floor a unique item lies on as where it was picked up', () => {
    expect(repairUniquePickup({ itemId: 'dress', fromHolderId: null, toHolderId: 'player', locationId: 'bedroom', equipped: true }, floor))
      .toEqual({ itemId: 'dress', fromHolderId: null, toHolderId: 'player', fromLocationId: 'bedroom', equipped: true });
  });

  test('leaves other patches alone', () => {
    const elsewhere = { itemId: 'dress', toHolderId: 'player', locationId: 'kitchen' };
    const typed = { itemId: 'coins', toHolderId: 'player', locationId: 'bedroom', quantity: 2 };
    const explicit = { itemId: 'dress', toHolderId: 'player', fromLocationId: 'bedroom' };
    expect(repairUniquePickup(elsewhere, floor)).toBe(elsewhere);
    expect(repairUniquePickup(typed, floor)).toBe(typed);
    expect(repairUniquePickup(explicit, floor)).toBe(explicit);
  });
});

describe('keepRejectedObjects', () => {
  const scene = { locationId: 'bedroom', objectIds: ['dress', 'lamp'] };

  test('puts back an item whose inventory change was refused', () => {
    expect(keepRejectedObjects({ objectIds: ['lamp'] }, scene, new Set(['dress']))).toEqual({ objectIds: ['lamp', 'dress'] });
  });

  test('keeps the patch when nothing was refused or the scene moves', () => {
    const patch = { objectIds: ['lamp'] };
    expect(keepRejectedObjects(patch, scene, new Set())).toBe(patch);
    const moved = { locationId: 'hall', objectIds: [] };
    expect(keepRejectedObjects(moved, scene, new Set(['dress']))).toBe(moved);
    const castOnly = { participantIds: ['ana'] };
    expect(keepRejectedObjects(castOnly, scene, new Set(['dress']))).toBe(castOnly);
  });
});
