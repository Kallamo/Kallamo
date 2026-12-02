// What a sheet the Narrative State creates is filled with at once, from the scene that brought it in.
// A person, a single creature, an item or a place is written whole: the scene is the constraint and
// what it leaves open is made up to fit. Other types take only what the scene shows; their lore and
// links to places wait for Update entities, which reads every passage that mentions them.

// Sections of the sheet filled at birth, by type. A user's field placed there goes with them, and so
// does one placed in no section (it shows under More details).
const FIRST_FILL_SECTIONS = {
  Characters: ['identity'],
  // Older templates stored a creature's details section as overview.
  Creatures: ['details', 'overview'],
  Items: ['details'],
  Locations: ['overview'],
  Factions: ['desc'],
  Races: ['desc'],
};

// The sheet's own fields in those sections. Description sits in them for some types and waits.
const FIRST_FILL_NATIVE = {
  Characters: ['status', 'gender', 'age'],
  Creatures: ['status', 'disposition', 'nature', 'abundance', 'threat', 'abilities'],
  Items: ['itemType', 'abundance'],
  Locations: ['locationType', 'size'],
  Factions: [],
  Races: [],
};

// At birth the scene is all there is, so what it plainly shows counts, not only what it states.
// Every other field keeps the guidance Update entities uses.
const FIRST_FILL_GUIDANCE = {
  status: 'alive when they act, speak or are seen alive in the scene; deceased or missing only when the scene says so.',
  gender: 'The gender the scene states, or the one its pronouns and gendered words for them show. Never from the name alone.',
  age: 'The age the scene states, or an approximate one it plainly gives or shows ("about forty", "an old woman", "a boy of ten"), as a number or a short phrase. Never computed from dates.',
};

// Written whole at birth. A creature group stays out: it is a kind of creature, not someone met.
const isWrittenWhole = entity => ['Characters', 'Items', 'Locations'].includes(entity?.type)
  || (entity?.type === 'Creatures' && (entity.data?.scope || 'individual') !== 'group');

// What each field holds when it is made up. What counts as shown is FIRST_FILL_GUIDANCE's, then
// the Update entities guidance.
const NEW_SHEET_GUIDANCE = {
  status: 'alive, unless the scene shows otherwise.',
  gender: 'One fitting who they are in the scene.',
  age: 'A number or a short phrase fitting how they come across.',
  appearance: 'Two or three sentences: build, face, hair, eyes, marks, voice, usual dress. Never gear, a pose or a passing state.',
  personality: 'Two or three sentences: temperament, values, habits, one contradiction. Fit how they acted in the scene without making one reaction the whole of them.',
  disposition: 'Its default attitude toward people it meets.',
  nature: 'Its category, such as Beast, Spirit or Construct.',
  abundance: 'How common its kind is in the world.',
  threat: 'How dangerous it is in general.',
  abilities: 'What it can do again and again, in a sentence or a short list.',
  locationType: 'The kind of place, such as tavern, harbor, forest or city.',
  size: 'region for a land crossed by travel, area for a city or district people move around in, place for where one scene happens, spot for a room inside a place.',
  itemType: 'Its category by what it is for.',
  description: 'Two or three sentences on what it is, what it looks like and what it is for.',
};

const isEmpty = value => value === undefined || value === null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
// A state the sheet starts in when nothing is known yet.
const UNSET = { status: 'unknown', disposition: 'unknown' };

function sameValue(left, right) {
  try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
}

/**
 * The empty fields a new sheet asks for: its own fields of the type's sections that the sheet can
 * hold, and the user's read-write fields placed there or nowhere. A field still at its default counts
 * as empty.
 */
function firstFillFields(entity, { allowedNative = [], customDefinitions = [], layout = {} } = {}) {
  const sections = FIRST_FILL_SECTIONS[entity?.type];
  if (!sections) return { native: [], custom: [] };
  const data = entity.data || {};
  const custom = data.customFields && typeof data.customFields === 'object' ? data.customFields : {};
  const placed = layout?.fieldSections || {};
  return {
    native: (FIRST_FILL_NATIVE[entity.type] || []).filter(key => allowedNative.includes(key) && (isEmpty(data[key]) || data[key] === UNSET[key])),
    custom: customDefinitions.filter(field => {
      if (field.aiAccess && field.aiAccess !== 'read-write') return false;
      const section = placed[field.id];
      // A default is where a new sheet starts, not something the scene showed: the scene may replace it.
      const unshown = isEmpty(custom[field.key]) || (field.hasDefault && sameValue(custom[field.key], field.defaultValue));
      return (!section || sections.includes(section)) && unshown;
    }),
  };
}

/**
 * Every empty field a sheet written whole asks for: all of its own fields the sheet can hold, and
 * every read-write field of the user's, wherever it sits. A field still at its default counts as empty.
 */
function newSheetFields(entity, { allowedNative = [], customDefinitions = [] } = {}) {
  if (!isWrittenWhole(entity)) return { native: [], custom: [] };
  const data = entity.data || {};
  const custom = data.customFields && typeof data.customFields === 'object' ? data.customFields : {};
  return {
    native: allowedNative.filter(key => isEmpty(data[key]) || data[key] === UNSET[key]),
    custom: customDefinitions.filter(field => (!field.aiAccess || field.aiAccess === 'read-write')
      && (isEmpty(custom[field.key]) || (field.hasDefault && sameValue(custom[field.key], field.defaultValue)))),
  };
}

/** The keys whose value is still the one made up at birth: the story has not shown them yet. */
function inventedFieldKeys(data) {
  const invented = data?.inventedAtCreation;
  if (!invented || typeof invented !== 'object') return [];
  const custom = data.customFields && typeof data.customFields === 'object' ? data.customFields : {};
  return Object.entries(invented)
    .filter(([key, value]) => sameValue(key.startsWith('customFields.') ? custom[key.slice('customFields.'.length)] : data[key], value))
    .map(([key]) => key);
}

module.exports = {
  FIRST_FILL_SECTIONS, FIRST_FILL_NATIVE, FIRST_FILL_GUIDANCE, NEW_SHEET_GUIDANCE,
  firstFillFields, newSheetFields, inventedFieldKeys, isWrittenWhole,
};
