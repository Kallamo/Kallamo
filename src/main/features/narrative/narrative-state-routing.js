const NARRATIVE_DOMAINS = [
  'entity',
  'scene',
  'resource',
  'condition',
  'inventory',
  'awareness',
  'knowledge',
  'belief',
  'memory',
  'relationship',
  'fact',
];

/**
 * Only mechanical domains may be decided by a pattern: the evidence is in the words. Whether
 * dialogue produced lasting knowledge is a judgement about consequence, so the epistemic ones are absent.
 */
const MECHANICAL_DOMAINS = new Set([
  'entity',
  'scene',
  'resource',
  'condition',
  'inventory',
]);

const EPISTEMIC_DOMAINS = new Set([
  'awareness',
  'knowledge',
  'belief',
  'memory',
  'relationship',
  'fact',
]);

const SIGNAL_PATTERNS = [
  {
    domain: 'inventory',
    action: 'equip',
    strong: true,
    pattern: /\b(equip(?:s|ped|ping)?|unequip(?:s|ped|ping)?|wear(?:s|ing)?|wore|draw(?:s|n)?|sheathe[ds]?|brandishe[ds]?)\b/i,
  },
  {
    domain: 'inventory',
    action: 'transfer',
    strong: true,
    pattern: /\b(gave|given|hand(?:s|ed|ing)?|pass(?:es|ed|ing)?|transfer(?:s|red|ring)?|receiv(?:e[sd]?|ing)|took from)\b/i,
  },
  {
    domain: 'inventory',
    action: 'drop',
    strong: true,
    pattern: /\b(drop(?:s|ped|ping)?|discard(?:s|ed|ing)?|leave(?:s)? (?:it|them) (?:on|at)|left (?:it|them) (?:on|at))\b/i,
  },
  {
    domain: 'inventory',
    action: 'pick-up',
    strong: true,
    pattern: /\b(pick(?:s|ed|ing)? up|collect(?:s|ed|ing)?|retrieve[ds]?|grab(?:s|bed|bing)?)\b/i,
  },
  {
    domain: 'inventory',
    action: 'consume',
    strong: true,
    pattern: /\b(drank|drink(?:s|ing)?|ate|eat(?:s|ing)?|consum(?:e[ds]?|ing)|used up)\b/i,
  },
  {
    domain: 'inventory',
    action: 'lose',
    strong: true,
    pattern: /\b(lost|lose[sd]?|stole|stolen|robbed)\b/i,
  },
  {
    domain: 'scene',
    action: 'movement',
    strong: true,
    pattern: /\b(enter(?:s|ed|ing)?|arrive[sd]?|leave[sd]?|depart(?:s|ed)?|approach(?:es|ed)?|sit(?:s|ting)? down|sat down|descend(?:s|ed)?|ascend(?:s|ed)?)\b/i,
  },
  {
    domain: 'resource',
    action: 'resource-change',
    strong: true,
    pattern: /\b(gain(?:s|ed)?|lose[sd]?|spend(?:s|ing)?|spent|heal(?:s|ed)?|recover(?:s|ed)?|damage[sd]?|restore[sd]?)\b/i,
  },
  {
    domain: 'knowledge',
    action: 'disclosure',
    strong: false,
    pattern: /\b(reveal(?:s|ed)?|explain(?:s|ed)?|inform(?:s|ed)?|confess(?:es|ed)?|warn(?:s|ed)?|teach(?:es|t)?|discover(?:s|ed)?|recognize[sd]?)\b/i,
  },
  {
    domain: 'knowledge',
    action: 'dialogue',
    strong: false,
    pattern: /(^|\n)\s*[—-]\s*\p{L}|["“”][^"“”]{2,}["“”]/u,
  },
  {
    domain: 'relationship',
    action: 'relationship-change',
    strong: true,
    pattern: /\b(betray(?:s|ed)?|forgive[sn]?|swear(?:s)? loyalty|owes? (?:him|her|them)|romance[sd]?|betrayal)\b/i,
  },
  {
    domain: 'relationship',
    action: 'interaction',
    strong: false,
    pattern: /\b(speak(?:s|ing)? to|spoke to|talk(?:s|ed|ing)? to|address(?:es|ed)?|convers(?:e[sd]?|ing)|listen(?:s|ed|ing)? to|overhear(?:s|d|ing)?|hear(?:s|d|ing)? .*\b(?:say|speak|talk))\b/i,
  },
  {
    domain: 'entity',
    action: 'introduction',
    strong: true,
    pattern: /\b(introduc(?:e[sd]?|ing)|meet(?:s)? for the first time|named (?:himself|herself|themselves))\b/i,
  },
];

function stripDiacritics(value) {
  return String(value || '').normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function normalizeNarrativeText(value) {
  return stripDiacritics(value).toLocaleLowerCase();
}

function parseAliases(value) {
  if (Array.isArray(value)) return value.map(String);
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return String(value || '').split(',').map(alias => alias.trim()).filter(Boolean);
  }
}

function containsName(text, name, normalize = normalizeNarrativeText) {
  const normalizedName = normalize(name).trim();
  if (normalizedName.length < 2) return false;
  const escaped = normalizedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'u').test(text);
}

// A one-word name can also be a common word ("Threshold", "Hope"), so one with capitals only counts written as stored.
function mentionsEntityName(text, foldedText, name) {
  const trimmed = stripDiacritics(name).trim();
  const isOneWord = !/\s/.test(trimmed);
  if (!isOneWord || trimmed === trimmed.toLocaleLowerCase()) return containsName(foldedText, name);
  return containsName(text, trimmed, stripDiacritics);
}

function findEvidence(text, pattern) {
  const match = pattern.exec(text);
  if (!match) return '';
  const start = Math.max(0, text.lastIndexOf('\n', match.index) + 1);
  const nextBreak = text.indexOf('\n', match.index + match[0].length);
  const end = nextBreak === -1 ? text.length : nextBreak;
  return text.slice(start, end).trim().slice(0, 320);
}

function extractNarrativeSignals({ userMessage, narrativeResponse, entities = [] }) {
  const sourceText = `${String(userMessage || '')}\n${String(narrativeResponse || '')}`;
  const plainText = stripDiacritics(sourceText);
  const normalizedText = plainText.toLocaleLowerCase();
  const mentionedEntityIds = [];
  const mentionedItemIds = [];
  const mentionedActorIds = [];

  for (const entity of entities) {
    const names = [entity.canonicalName, ...parseAliases(entity.aliases)];
    if (!names.some(name => mentionsEntityName(plainText, normalizedText, name))) continue;
    mentionedEntityIds.push(entity.id);
    if (entity.type === 'Items') mentionedItemIds.push(entity.id);
    if (entity.type === 'Characters' || entity.type === 'Creatures') mentionedActorIds.push(entity.id);
  }

  const signals = SIGNAL_PATTERNS.flatMap(definition => {
    const evidence = findEvidence(sourceText, definition.pattern);
    return evidence ? [{
      domain: definition.domain,
      action: definition.action,
      strength: definition.strong ? 'strong' : 'candidate',
      evidence,
    }] : [];
  });

  return {
    candidateDomains: unique(signals.map(signal => signal.domain)),
    strongDomains: unique(signals.filter(signal => signal.strength === 'strong').map(signal => signal.domain)),
    mentionedEntityIds: unique(mentionedEntityIds),
    mentionedItemIds: unique(mentionedItemIds),
    mentionedActorIds: unique(mentionedActorIds),
    signals: signals.slice(0, 12),
  };
}

/** The mechanical domains whose tracked names (a resource, a condition) the turn uses. */
function mentionedMechanics({ userMessage, narrativeResponse, terms = [] }) {
  const text = normalizeNarrativeText(`${String(userMessage || '')}
${String(narrativeResponse || '')}`);
  return unique(terms.filter(term => containsName(text, term.name)).map(term => term.domain));
}

/** @param {{ triage: any, signals: any, hasResourceDefinitions?: boolean, reachableItemIds?: string[], namedMechanics?: string[] }} input */
function resolveNarrativeRouting({ triage, signals, hasResourceDefinitions = true, reachableItemIds = [], namedMechanics = [] }) {
  const triageDomains = unique(
    (Array.isArray(triage?.types) ? triage.types : []).filter(type => NARRATIVE_DOMAINS.includes(type))
  );
  const selectedDomains = new Set(triage?.consequential ? triageDomains : []);
  const forceReasons = [];

  // Meaning-based checks, so they hold in any language. A quantity that changes in a world without
  // resources can only be an item, like coins paid; resource stays for skills and progression.
  if (selectedDomains.has('resource') && !hasResourceDefinitions && !selectedDomains.has('inventory')) {
    selectedDomains.add('inventory');
    forceReasons.push('resource-without-definitions');
  }
  // A turn about an item within reach may hand it over, whatever words it uses.
  const reachable = new Set(reachableItemIds);
  const triageItems = [...(Array.isArray(triage?.entityIds) ? triage.entityIds : []), ...(Array.isArray(triage?.aboutIds) ? triage.aboutIds : [])];
  if (triage?.consequential && !selectedDomains.has('inventory') && triageItems.some(id => reachable.has(id))) {
    selectedDomains.add('inventory');
    forceReasons.push('item-in-reach');
  }

  // A turn that names someone's resource or condition is read for it, whatever the triage marked.
  for (const domain of namedMechanics) {
    if (!triage?.consequential || !MECHANICAL_DOMAINS.has(domain) || selectedDomains.has(domain)) continue;
    selectedDomains.add(domain);
    forceReasons.push(`mechanic-named-${domain}`);
  }

  for (const domain of signals.strongDomains || []) {
    if (!MECHANICAL_DOMAINS.has(domain) || selectedDomains.has(domain)) continue;
    selectedDomains.add(domain);
    forceReasons.push(`explicit-${domain}-signal`);
  }

  // The triage marks a newcomer by meaning, in any language; the English cue is only a backstop.
  const hasIntroduction = triageDomains.includes('entity')
    || (signals.signals || []).some(signal => signal.domain === 'entity' && signal.action === 'introduction');
  if (selectedDomains.has('entity') && hasIntroduction) {
    if (!selectedDomains.has('scene')) {
      selectedDomains.add('scene');
      forceReasons.push('entity-presence-signal');
    }
    if (!selectedDomains.has('relationship')) {
      selectedDomains.add('relationship');
      forceReasons.push('entity-first-contact-signal');
    }
  }

  const changesSceneObjects = (signals.signals || []).some(signal =>
    signal.domain === 'inventory' && ['drop', 'pick-up', 'consume'].includes(signal.action)
  );
  if (selectedDomains.has('inventory') && changesSceneObjects && !selectedDomains.has('scene')) {
    selectedDomains.add('scene');
    forceReasons.push('inventory-scene-object-signal');
  }

  if (triage?.consequential && selectedDomains.size === 0) {
    for (const domain of signals.candidateDomains || []) selectedDomains.add(domain);
  }

  const domains = NARRATIVE_DOMAINS.filter(domain => selectedDomains.has(domain));
  // The epistemic domains share one prompt and one context, so naming several of them is one
  // breadth, not several; otherwise the cost would follow how many labels the triage wrote.
  const breadth = domains.filter(domain => !EPISTEMIC_DOMAINS.has(domain)).length + (hasEpistemicDomain(domains) ? 1 : 0);
  const requiresFullAnalysis = Boolean(triage?.requiresFullAnalysis) || breadth >= 4;
  if (requiresFullAnalysis && !triage?.requiresFullAnalysis) forceReasons.push('four-or-more-domains');
  // Overriding the triage costs a full analysis, so only mechanical evidence earns it.
  const forceDeepAnalysis = !triage?.consequential
    && domains.some(domain => MECHANICAL_DOMAINS.has(domain));

  return {
    selectedDomains: domains,
    forceDeepAnalysis,
    forceReasons,
    requiresFullAnalysis,
    mode: domains.length === 0
      ? 'none'
      : requiresFullAnalysis
        ? 'full'
        : domains.length === 1
          ? 'single-domain'
          : 'multi-domain',
  };
}

const MANIFEST_EVIDENCE_CHARS = 240;

/**
 * Grouped by subject, with each target under its state. An undetermined pair says nothing the
 * absence of the pair does not, and source ids name records the analysis cannot read, so both stay out.
 */
function compactNarrativeManifest(manifest, subjectIds, targetIds) {
  if (!manifest) return null;
  const subjects = new Set(subjectIds);
  const targets = new Set(targetIds);
  const bySubject = new Map();
  const entryFor = subjectId => {
    if (!bySubject.has(subjectId)) bySubject.set(subjectId, { subjectId });
    return bySubject.get(subjectId);
  };
  const add = (entry, key, value) => { (entry[key] ||= []).push(value); };
  for (const assessment of manifest.assessments || []) {
    if (!subjects.has(assessment.subjectId) || !targets.has(assessment.targetId)) continue;
    if (assessment.state === 'undetermined') continue;
    const entry = entryFor(assessment.subjectId);
    if (assessment.state === 'evidence-candidate') {
      const evidence = String(assessment.evidence || '').trim().slice(0, MANIFEST_EVIDENCE_CHARS);
      add(entry, 'candidates', evidence ? { targetId: assessment.targetId, evidence } : { targetId: assessment.targetId });
    } else {
      add(entry, assessment.state || 'confirmed', assessment.targetId);
    }
  }
  for (const pair of manifest.deepenedPairs || []) {
    if (subjects.has(pair.subjectId) && targets.has(pair.targetId)) add(entryFor(pair.subjectId), 'deepened', pair.targetId);
  }
  return {
    sceneId: manifest.sceneId,
    playerSubjectId: manifest.playerSubjectId,
    subjectIds: (manifest.subjectIds || []).filter(subjectId => subjects.has(subjectId)),
    targetIds: (manifest.targetIds || []).filter(targetId => targets.has(targetId)),
    subjects: [...bySubject.values()],
  };
}

/**
 * Speakers join the participants; a participant left out for two turns steps back to nearby. Never
 * removes anyone from the place (see docs/narrative-state.md). Returns only the arrays that change.
 * @param {{ scene: any, playerId?: string|null, speakerIds?: Iterable<string>, involvedIds?: Iterable<string>,
 *   previous?: { involvedIds?: Iterable<string> }|null }} input
 * @returns {{ participantIds?: string[], possibleObserverIds?: string[], nearbyIds?: string[] }}
 */
function resolveSceneCast({ scene, playerId = null, speakerIds = [], involvedIds = [], previous = null }) {
  if (!scene) return {};
  const keep = id => id && id !== playerId;
  const participants = (scene.participantIds || []).filter(keep);
  const observers = (scene.possibleObserverIds || []).filter(keep);
  const nearby = (scene.nearbyIds || []).filter(keep);
  const speakers = new Set(speakerIds);
  const involved = new Set([...involvedIds, ...speakers]);
  const previousInvolved = previous?.involvedIds ? new Set(previous.involvedIds) : null;

  const idle = id => previousInvolved && !involved.has(id) && !previousInvolved.has(id);

  const nextParticipants = [];
  const nextObservers = [];
  const nextNearby = [];
  for (const id of participants) (idle(id) ? nextNearby : nextParticipants).push(id);
  for (const id of observers) (speakers.has(id) ? nextParticipants : nextObservers).push(id);
  for (const id of nearby) (speakers.has(id) ? nextParticipants : nextNearby).push(id);

  const same = (a, b) => a.length === b.length && a.every(id => b.includes(id));
  /** @type {{ participantIds?: string[], possibleObserverIds?: string[], nearbyIds?: string[] }} */
  const patch = {};
  if (!same(nextParticipants, participants)) patch.participantIds = [...new Set(nextParticipants)];
  if (!same(nextObservers, observers)) patch.possibleObserverIds = [...new Set(nextObservers)];
  if (!same(nextNearby, nearby)) patch.nearbyIds = [...new Set(nextNearby)];
  return patch;
}

const HOLDER_RECORD_TYPES = new Set(['knowledge', 'belief', 'memory']);

/**
 * Presence decides how much of a perspective is read, never whether: someone left out of
 * presentIds still keeps what they hold about the focus.
 * @param {{ candidateIds: Iterable<string>, sceneIds: Iterable<string>, presentIds?: string[] | null }} input
 */
function resolveAnalysisHolders({ candidateIds, sceneIds, presentIds }) {
  const candidates = [...new Set(candidateIds)];
  if (!Array.isArray(presentIds)) return { present: new Set(candidates), mentioned: new Set() };
  const present = new Set([...sceneIds, ...presentIds].filter(id => candidates.includes(id)));
  return { present, mentioned: new Set(candidates.filter(id => !present.has(id))) };
}

const RESERVED = { intents: 30, outOfReach: 10 };

/**
 * Knowledge, beliefs and memories only change for someone who perceived the turn, so they are kept
 * by holder; facts by what they are about. Relationships have their own baseline.
 * With topicIds, a present holder outside fullHolderIds keeps only records about those topics, the
 * only ones a turn can change; without them every present holder is read in full.
 * With withRefs, each knowledge, belief and memory sent gets a ref, and refs maps it back to its row.
 * @param {Array<{ type: string, subjectId: string | null, value: any, interpreter?: string }>} rows
 * @param {{ holderIds: Iterable<string>, mentionedHolderIds?: Iterable<string>, targetIds: Iterable<string>, focusIds: Iterable<string>, topicIds?: Iterable<string> | null, fullHolderIds?: Iterable<string>, limit?: number, withRefs?: boolean }} options
 */
function selectPerspectiveRecords(rows, { holderIds, mentionedHolderIds = [], targetIds, focusIds, topicIds = null, fullHolderIds = [], limit = 120, withRefs = false }) {
  const holders = new Set(holderIds);
  const mentionedHolders = new Set(mentionedHolderIds);
  const targets = new Set(targetIds);
  const focus = new Set(focusIds);
  const topics = topicIds ? new Set(topicIds) : null;
  const fullHolders = new Set(fullHolderIds);
  const active = (rows || []).filter(row => row.type !== 'relationship'
    && (row.value?.status === undefined || row.value.status === 'active'));
  const superseded = new Set(active.map(row => row.value.supersedesMemoryId).filter(Boolean));
  const scored = [];
  for (const row of active) {
    const value = row.value;
    if (row.type === 'memory' && superseded.has(value.id)) continue;
    const about = [value.proposition?.subjectId, value.entityId, ...(value.relatedEntityIds || [])].filter(Boolean);
    const inFocus = about.some(id => focus.has(id));
    const onTopic = Boolean(topics) && about.some(id => topics.has(id));
    if (HOLDER_RECORD_TYPES.has(row.type)) {
      if (!holders.has(row.subjectId) && !(inFocus && mentionedHolders.has(row.subjectId))) continue;
      if (topics && holders.has(row.subjectId) && !fullHolders.has(row.subjectId) && !onTopic) continue;
    } else if (!inFocus && !onTopic && !about.some(id => targets.has(id))) {
      continue;
    }
    scored.push({ row, inFocus, onTopic });
  }
  // Rows arrive newest first, and a stable sort keeps that order inside each group.
  scored.sort((a, b) => Number(b.onTopic) - Number(a.onTopic) || Number(b.inFocus) - Number(a.inFocus));
  // What ages worst goes first, however old: open intents, which the story settles, and what is out
  // of reach for now, which the story can bring back. Without a place of their own they fall past the limit.
  const relevant = ({ row, inFocus, onTopic }) => HOLDER_RECORD_TYPES.has(row.type) && holders.has(row.subjectId) && (onTopic || inFocus);
  const intents = scored.filter(item => relevant(item) && item.row.value.category === 'intent').slice(0, RESERVED.intents);
  const outOfReach = scored.filter(item => relevant(item) && item.row.value.accessibility === 'suppressed').slice(0, RESERVED.outOfReach);
  const reserved = new Set([...intents, ...outOfReach]);
  scored.splice(0, scored.length, ...intents, ...outOfReach.filter(item => !intents.includes(item)), ...scored.filter(item => !reserved.has(item)));
  // The same record can be stored twice, by two events that told it; it is read once.
  const seen = new Set();
  const records = [];
  const sources = [];
  for (const { row } of scored) {
    const record = compactPerspectiveRecord(row);
    const key = JSON.stringify(record);
    if (seen.has(key)) continue;
    seen.add(key);
    records.push(record);
    sources.push(row);
  }
  const sent = records.slice(0, limit);
  const reservedUse = { intents: intents.length, outOfReach: outOfReach.length };
  if (!withRefs) return { records: sent, candidates: records.length, reserved: reservedUse };
  const refs = new Map();
  const referenced = sent.map((record, index) => {
    const row = sources[index];
    if (!HOLDER_RECORD_TYPES.has(row.type) || !row.value?.id) return record;
    // Never shaped like an entity label, which the reply's label decoding would turn into an id.
    const ref = `#${refs.size + 1}`;
    refs.set(ref, row);
    return { ref, ...record };
  });
  return { records: referenced, candidates: records.length, refs, reserved: reservedUse };
}

// Enough to recognise what is already recorded, which is all the analysis reads these for. Whole
// memories made this the bulk of the analysis input in long campaigns.
const PERSPECTIVE_TEXT_LIMIT = 280;

function shortenText(text) {
  if (typeof text !== 'string' || text.length <= PERSPECTIVE_TEXT_LIMIT) return text;
  return `${text.slice(0, PERSPECTIVE_TEXT_LIMIT).trimEnd()}…`;
}

// Ids and provenance stay out of the payload; a record the analysis may change is named by a ref.
function compactPerspectiveRecord({ type, subjectId, value }) {
  return {
    type,
    ...(HOLDER_RECORD_TYPES.has(type) ? { subjectId } : {}),
    ...(value.proposition ? { proposition: { ...value.proposition, ...(typeof value.proposition.object === 'string' ? { object: shortenText(value.proposition.object) } : {}) } } : {}),
    ...(value.summary ? { summary: shortenText(value.summary) } : {}),
    ...(value.entityId ? { entityId: value.entityId } : {}),
    ...(value.acquisition ? { acquisition: value.acquisition } : {}),
    ...(value.accessibility && value.accessibility !== 'available' ? { accessibility: value.accessibility } : {}),
    ...(value.category === 'intent' ? { category: 'intent' } : {}),
    ...((type === 'knowledge' || type === 'belief') && Number(value.confidence) < 1 ? { confidence: Number(value.confidence) } : {}),
    ...(value.negated === true ? { negated: true } : {}),
    ...(value.attitude === 'suspects' ? { attitude: 'suspects' } : {}),
    ...(value.heldById ? { heldById: value.heldById } : {}),
  };
}

function groupKnowledgeCardRows(rows) {
  const cards = new Map();
  for (const row of rows || []) {
    const key = `${row.ownerId}\u0000${row.targetId}\u0000${row.cardId}`;
    const card = cards.get(key) || {
      ownerId: row.ownerId,
      targetId: row.targetId,
      cardId: row.cardId,
      knownAs: row.knownAs,
      fieldKeys: [],
    };
    if (row.fieldKey && !card.fieldKeys.includes(row.fieldKey)) card.fieldKeys.push(row.fieldKey);
    cards.set(key, card);
  }
  return [...cards.values()];
}

// What happened to the place this turn, so the report can say why the location stayed put.
function summarizeSceneLocation({ analyzed, fromLocationId = null, rejected = null, change = null }) {
  if (!analyzed) return { outcome: 'not-analyzed', fromLocationId };
  if (rejected) {
    return { outcome: 'rejected', reason: rejected.reason, fromLocationId, locationId: rejected.locationId ?? null };
  }
  const locationId = change?.patch?.locationId;
  if (!locationId) return { outcome: 'kept', fromLocationId };
  return { outcome: change.status === 'applied' ? 'moved' : 'awaiting-approval', fromLocationId, locationId };
}

function hasEpistemicDomain(domains) {
  return domains.some(domain => EPISTEMIC_DOMAINS.has(domain));
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

module.exports = {
  EPISTEMIC_DOMAINS,
  MECHANICAL_DOMAINS,
  NARRATIVE_DOMAINS,
  compactNarrativeManifest,
  extractNarrativeSignals,
  groupKnowledgeCardRows,
  hasEpistemicDomain,
  mentionedMechanics,
  resolveAnalysisHolders,
  resolveNarrativeRouting,
  resolveSceneCast,
  selectPerspectiveRecords,
  summarizeSceneLocation,
};
