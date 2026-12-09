// An equipment-only change that restates the item's current state is not a change.
function isUnchangedEquipment(patch, currentInventoryState) {
    if (!patch?.holderId || typeof patch.equipped !== 'boolean') return false;
    if (patch.fromHolderId || patch.toHolderId || patch.fromLocationId || patch.locationId) return false;
    const held = (currentInventoryState || []).filter(item =>
        item.itemId === patch.itemId && item.holderId === patch.holderId
    );
    return held.length > 0 && held.some(item => Boolean(item.equipped) === patch.equipped);
}

// Small models put the floor a unique item was taken from in locationId, the drop target.
function repairUniquePickup(patch, currentLocationInventoryState) {
    if (!patch?.toHolderId || !patch.locationId || patch.fromLocationId) return patch;
    const lying = (currentLocationInventoryState || []).some(item =>
        item.itemId === patch.itemId && item.nature === 'unique' && item.locationId === patch.locationId
    );
    if (!lying) return patch;
    const { locationId, ...rest } = patch;
    return { ...rest, fromLocationId: locationId };
}

// The scene patch may drop an item it expects the inventory to take; if that change fails, the item stays.
// A patch that moves the scene lists the new place's objects, so nothing is carried over.
function keepRejectedObjects(scenePatch, scene, rejectedItemIds) {
    if (!Array.isArray(scenePatch?.objectIds) || !rejectedItemIds?.size) return scenePatch;
    if (scenePatch.locationId && scenePatch.locationId !== scene?.locationId) return scenePatch;
    const kept = (scene?.objectIds || []).filter(id => rejectedItemIds.has(id) && !scenePatch.objectIds.includes(id));
    return kept.length ? { ...scenePatch, objectIds: [...scenePatch.objectIds, ...kept] } : scenePatch;
}

module.exports = { isUnchangedEquipment, repairUniquePickup, keepRejectedObjects };
