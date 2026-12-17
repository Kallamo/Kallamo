import { Award, BookOpen, ChevronsUp, Clock3, Gauge, HeartPulse, MapPin, Package, SquarePlus } from 'lucide-react';

// Colour names the kind of change, in the chat panel and in Configuration alike.
// Whole class strings so Tailwind can see them.
export const CHANGE_KINDS = {
  scene: { label: 'Scene', icon: MapPin, group: 'Scene', chip: 'bg-entity-location/14 text-entity-location', dot: 'bg-entity-location', bullet: 'text-entity-location' },
  narrative: { label: 'Narrative', icon: BookOpen, group: 'Story events', chip: 'bg-entity-event/14 text-entity-event', dot: 'bg-entity-event', bullet: 'text-entity-event' },
  inventory: { label: 'Inventory', icon: Package, group: 'Items', chip: 'bg-entity-item/14 text-entity-item', dot: 'bg-entity-item', bullet: 'text-entity-item' },
  resource: { label: 'State', icon: Gauge, group: 'Resources', chip: 'bg-status-warning/14 text-status-warning', dot: 'bg-status-warning', bullet: 'text-status-warning' },
  progress: { label: 'Progress', icon: ChevronsUp, group: 'Progression', chip: 'bg-entity-creature/14 text-entity-creature', dot: 'bg-entity-creature', bullet: 'text-entity-creature' },
  skill: { label: 'Skill', icon: Award, group: 'Skills', chip: 'bg-entity-creature/14 text-entity-creature', dot: 'bg-entity-creature', bullet: 'text-entity-creature' },
  condition: { label: 'Condition', icon: HeartPulse, group: 'Conditions', chip: 'bg-status-danger/12 text-status-danger', dot: 'bg-status-danger', bullet: 'text-status-danger' },
  entity: { label: 'Entity', icon: SquarePlus, group: 'New in the world', chip: 'bg-entity-concept/12 text-entity-concept', dot: 'bg-entity-concept', bullet: 'text-entity-concept' },
  time: { label: 'Time', icon: Clock3, group: 'Time', chip: 'bg-status-info/14 text-status-info', dot: 'bg-status-info', bullet: 'text-status-info' }
};

export const kindOf = kind => CHANGE_KINDS[kind] || CHANGE_KINDS.entity;

/** Skill changes from the roleplay configuration, named and ready for the change lists. */
export function skillChangeItems(configuration) {
  const catalog = configuration?.skills?.catalog || [];
  const names = new Map(catalog.map(skill => [skill.id, skill.name]));
  const ranks = configuration?.skills?.config?.ranks || [];
  return (configuration?.skillChanges || []).map(change => ({
    ...change, kind: 'skill', skillKind: change.kind, skillName: names.get(change.skillId) || 'A skill', ranks
  }));
}

/** Condition changes from the roleplay configuration, named and ready for the change lists. */
export function conditionChangeItems(configuration) {
  const names = new Map((configuration?.conditions?.catalog || []).map(condition => [condition.id, condition.name]));
  return (configuration?.conditionChanges || []).map(change => ({
    ...change, kind: 'condition', conditionKind: change.kind, conditionName: names.get(change.conditionId) || 'A condition'
  }));
}

/** One line for a condition change: who, which condition, and what happened to it. */
export function describeConditionChange(change, who) {
  if (change.conditionKind === 'end') return `${who} no longer has ${change.conditionName}`;
  if (change.conditionKind === 'extend') return `${who}: ${change.conditionName} got worse`;
  return `${who} has ${change.conditionName}`;
}

/**
 * A turn's resource changes from story time, as one line: "Oxygen −1 (Mara), Stamina +3 (Tomas)".
 * Empty when nothing visible moved.
 */
export function describeTimeResourceChanges(changes, names, definitions) {
  const definitionNames = new Map((definitions || []).map(definition => [definition.id, definition.name]));
  return (changes || []).flatMap(change => {
    const delta = Math.round((change.delta ?? change.nextValue - change.previousValue) * 100) / 100;
    if (!delta) return [];
    const amount = `${delta > 0 ? '+' : '−'}${Math.abs(delta)}`;
    return [`${definitionNames.get(change.definitionId) || 'Tracked state'} ${amount} (${names.get(change.entityId) || 'someone'})`];
  }).join(', ');
}

/** Where a new character starts, as one line for the entity review. Empty when there is no profile. */
export function startingProfileText(profile) {
  if (!profile) return '';
  return [
    profile.level ? `Starts at level ${profile.level}.` : '',
    profile.attributes?.length ? `${profile.attributes.map(item => `${item.name} ${item.value}`).join(', ')}.` : '',
    profile.skills?.length ? `${profile.skills.map(item => `${item.name} (${item.rankName})`).join(', ')}.` : ''
  ].filter(Boolean).join(' ');
}

/** One line for a skill change: who, which skill, and the rank it moves to. */
export function describeSkillChange(change, who) {
  const rank = index => change.ranks?.[index] ?? '';
  if (change.skillKind === 'remove') return `${who} lost ${change.skillName}`;
  if (change.skillKind === 'create') return `${who}: new skill ${change.skillName} (${rank(change.nextRank)})`;
  if (change.skillKind === 'assign') return `${who} learned ${change.skillName} (${rank(change.nextRank)})`;
  return `${who}: ${change.skillName} ${rank(change.previousRank)} → ${rank(change.nextRank)}`;
}

const OPERATION_LABELS = {
  'assert-fact': 'Fact',
  'set-state': 'State',
  'record-observation': 'Noticed',
  'grant-awareness': 'Noticed',
  'grant-knowledge': 'Learned',
  'set-belief': 'Believes',
  'record-memory': 'Remembers',
  'set-relationship': 'Relationship'
};

const EVENT_LABELS = {
  movement: 'Moved',
  'possession-transfer': 'Handed over',
  revelation: 'Revealed',
  deception: 'Deceived',
  discovery: 'Discovered',
  'relationship-change': 'Relationship'
};

/** A readable name for a story event, from its first operation, then from the event type. */
export function narrativeEventLabel(record) {
  const operations = record?.proposal?.changeSet?.operations || [];
  const event = record?.proposal?.changeSet?.event;
  const first = operations[0];
  const status = first?.knowledge?.status || first?.memory?.status || first?.belief?.status;
  if (status === 'revoked' || status === 'forgotten' || status === 'abandoned') return 'Forgot';
  return OPERATION_LABELS[first?.type] || EVENT_LABELS[event?.type] || 'Event';
}

/** A readable name for an entity change: renamed, aliases, or what was introduced. */
export function entityChangeLabel(change) {
  const identity = change.identityUpdate;
  if (identity?.mergeIntoId) return 'Merge';
  if (identity?.canonicalName) return 'Renamed';
  if (identity) return 'New alias';
  if (change.status === 'conflicting') return 'Unclear';
  const proposal = change.proposal || {};
  if (proposal.type === 'Locations' && proposal.size) return `New ${proposal.size}`;
  if (proposal.type === 'Creatures' && proposal.scope === 'group') return 'New species';
  if (proposal.type === 'Races') return 'New race';
  const type = proposal.type?.replace(/s$/, '').toLowerCase() || 'entity';
  return `New ${type}`;
}
