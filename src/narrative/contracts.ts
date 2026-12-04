import type { KnowledgeCategory, MemoryCategory, RelationshipCause } from './narrative-taxonomy';

export const NARRATIVE_CONTRACT_VERSION = '1.0' as const;

export type NarrativeContractVersion = typeof NARRATIVE_CONTRACT_VERSION;
export type NarrativeId = string;
export type Confidence = number;
export type KnowledgeAccessibility = 'available' | 'suppressed' | 'inaccessible';

export type EntityKind = 'agent' | 'group' | 'object' | 'location' | 'species' | 'event' | 'concept';
export type EntityCapability =
  | 'appearance'
  | 'personality'
  | 'inventory'
  | 'relationships'
  | 'knowledge'
  | 'beliefs'
  | 'memory'
  | 'perspective';

export interface EntityReference {
  id: NarrativeId;
  projectId: NarrativeId;
  kind: EntityKind;
  typeId: string;
  name: string;
  aliases: string[];
  capabilities: EntityCapability[];
}

export type EntityFieldType =
  | 'short-text'
  | 'long-text'
  | 'number'
  | 'range'
  | 'boolean'
  | 'single-choice'
  | 'multiple-choice'
  | 'entity-reference'
  | 'entity-reference-list';

export interface EntityFieldOption {
  id: string;
  label: string;
}

export interface EntityFieldConstraints {
  min?: number;
  max?: number;
  step?: number;
}

export interface EntityFieldDefinition {
  id: NarrativeId;
  projectId: NarrativeId;
  typeId: string;
  key: string;
  label: string;
  valueType: EntityFieldType;
  options?: EntityFieldOption[];
  constraints?: EntityFieldConstraints;
  defaultValue?: unknown;
  required: boolean;
  position: number;
  aiAccess: 'read-write' | 'read-only' | 'hidden';
  aiGuidance?: string;
}

export interface NarrativePosition {
  sequence: number;
  timestamp?: string;
}

export interface Proposition {
  subjectId: NarrativeId;
  predicate: string;
  object: unknown;
}

export interface EvidenceReference {
  id: NarrativeId;
  originType: 'chat-message' | 'writing-document' | 'world-action' | 'worldbuild-update' | 'import';
  originId: NarrativeId;
  excerpt?: string;
}

export interface Provenance {
  interpreter: 'user' | 'deterministic' | 'model';
  interpreterId?: string;
  promptVersion?: string;
  schemaVersion: NarrativeContractVersion;
  createdAt: string;
}

export interface NarrativeFact {
  id: NarrativeId;
  referenceId?: NarrativeId;
  proposition: Proposition;
  relatedEntityIds?: NarrativeId[];
  /** What kind of durable statement this is. Absent on records written before the taxonomy. */
  category?: KnowledgeCategory;
  status: 'active' | 'superseded' | 'retracted';
  evidenceIds: NarrativeId[];
  /** The story day it became true, in the world calendar; absent when nobody said. */
  occurredOn?: WorldDay;
}

export interface NarrativeState {
  entityId: NarrativeId;
  property: string;
  value: unknown;
  effectiveFrom: NarrativePosition;
  /** Set only when the entity it describes was deleted. */
  status?: 'retired';
}

export interface Observation {
  subjectId: NarrativeId;
  eventId: NarrativeId;
  method: 'participant' | 'witness' | 'reported' | 'inferred';
  confidence: Confidence;
  factIds?: NarrativeId[];
}

export interface Awareness {
  id: NarrativeId;
  subjectId: NarrativeId;
  targetId: NarrativeId;
  status: 'active' | 'forgotten' | 'revoked' | 'superseded';
  sourceEventId: NarrativeId;
}

export interface Knowledge {
  id: NarrativeId;
  entryId?: NarrativeId;
  subjectId: NarrativeId;
  proposition: Proposition;
  sourceEventId: NarrativeId;
  acquisition: Observation['method'];
  confidence: Confidence;
  accessibility: KnowledgeAccessibility;
  status: 'active' | 'forgotten' | 'revoked' | 'superseded';
  /** Required of model-written records; optional so authored and older records stay valid. */
  category?: KnowledgeCategory;
  factIds?: NarrativeId[];
  /** Who passed this on. Reported acquisition only: a first-hand observation has no teller. */
  informantIds?: NarrativeId[];
  /** The record this one corrects, which ends when this one is written. */
  supersedesId?: NarrativeId;
  /** Holds that the proposition is not so. */
  negated?: boolean;
  /** Whether whoever told it meant it, as the narration shows; never shown to the holder. */
  intent?: 'honest' | 'deceptive';
  /** The teller's own record it was told from; a different proposition means it was heard wrong. */
  sourceRecordId?: NarrativeId;
  /** The records an inference rests on. */
  premiseIds?: NarrativeId[];
  /** Those a secret may be shared with; telling anyone else is a breach. */
  sharedWith?: NarrativeId[];
  /** How much it matters to its holder, 0 to 1; how slowly it fades. */
  salience?: number;
}

export interface Belief {
  id: NarrativeId;
  entryId?: NarrativeId;
  subjectId: NarrativeId;
  proposition: Proposition;
  sourceEventId: NarrativeId;
  confidence: Confidence;
  relationToCanon: 'aligned' | 'contradicted' | 'uncertain' | 'unknown';
  status: 'active' | 'superseded' | 'abandoned';
  category?: KnowledgeCategory;
  factIds?: NarrativeId[];
  supersedesId?: NarrativeId;
  /** A suspicion is weaker than a belief. */
  attitude?: 'believes' | 'suspects';
  negated?: boolean;
  informantIds?: NarrativeId[];
  intent?: 'honest' | 'deceptive';
  sourceRecordId?: NarrativeId;
  premiseIds?: NarrativeId[];
  /** Second order: the subject believes this holder holds the proposition, or with negated, does not. */
  heldById?: NarrativeId;
  salience?: number;
}

export interface NarrativeMemory {
  id: NarrativeId;
  /** Stays the same across revisions, so what refers to the memory survives an edit. */
  entryId?: NarrativeId;
  subjectId: NarrativeId;
  eventId: NarrativeId;
  summary: string;
  accessibility: KnowledgeAccessibility;
  /** Why this is worth remembering. A routine memory is not stored. */
  category?: MemoryCategory;
  status?: 'active' | 'superseded' | 'forgotten';
  supersedesMemoryId?: NarrativeId;
  /** Other memories this one gathers into a single account; they end when it is written. */
  mergesMemoryIds?: NarrativeId[];
  /** How much it matters to its holder, 0 to 1; how slowly it fades. */
  salience?: number;
  relatedEntityIds?: NarrativeId[];
  /** The story day it happened, in the world calendar; absent when nobody knows. */
  occurredOn?: WorldDay;
}

export interface WorldDay {
  eraId: string;
  year: number;
  month: number;
  day: number;
}

export interface RelationshipState {
  id: NarrativeId;
  sourceEntityId: NarrativeId;
  targetEntityId: NarrativeId;
  dimension: string;
  title?: string;
  value: number;
  previousValue?: number;
  description?: string;
  /** What in the scene actually moved the bar. */
  cause?: RelationshipCause;
  /** What the interpreter asked for, kept when the limits left the bar somewhere else. */
  requestedValue?: number;
  /** The story day of the change; some causes move a pair only once a day. */
  occurredOn?: WorldDay;
  sourceEventId: NarrativeId;
  /** Set only when an entity on either side was deleted, or a merge made both sides one entity. */
  status?: 'retired';
}

export interface Perspective {
  focalSubjectId?: NarrativeId;
  access: 'subjective' | 'omniscient' | 'explicit';
  allowedSubjectIds?: NarrativeId[];
}

export interface Scene {
  id: NarrativeId;
  projectId: NarrativeId;
  status: 'active' | 'completed';
  locationId?: NarrativeId;
  participantIds: NarrativeId[];
  possibleObserverIds: NarrativeId[];
  perspective: Perspective;
  position: NarrativePosition;
  origin?: Omit<EvidenceReference, 'id' | 'excerpt'>;
}

export type EventType =
  | 'movement'
  | 'possession-transfer'
  | 'revelation'
  | 'deception'
  | 'discovery'
  | 'relationship-change'
  | 'custom'
  /** Kallamo tidying what characters hold after a scene; never written by a model as a story event. */
  | 'maintenance';

export interface EventParticipant {
  entityId: NarrativeId;
  role: string;
}

export interface NarrativeEvent {
  id: NarrativeId;
  type: EventType;
  description: string;
  sceneId?: NarrativeId;
  locationId?: NarrativeId;
  participants: EventParticipant[];
  position: NarrativePosition;
  evidenceIds: NarrativeId[];
}

interface OperationBase {
  id: NarrativeId;
  evidenceIds: NarrativeId[];
}

export type NarrativeOperation =
  | (OperationBase & { type: 'assert-fact'; fact: NarrativeFact })
  | (OperationBase & { type: 'set-state'; state: NarrativeState })
  | (OperationBase & { type: 'record-observation'; observation: Observation })
  | (OperationBase & { type: 'grant-awareness'; awareness: Awareness })
  | (OperationBase & { type: 'grant-knowledge'; knowledge: Knowledge })
  | (OperationBase & { type: 'set-belief'; belief: Belief })
  | (OperationBase & { type: 'record-memory'; memory: NarrativeMemory })
  | (OperationBase & { type: 'set-relationship'; relationship: RelationshipState });

export interface NarrativeChangeSet {
  id: NarrativeId;
  event: NarrativeEvent;
  operations: NarrativeOperation[];
}

export interface NarrativeProposal {
  contractVersion: NarrativeContractVersion;
  id: NarrativeId;
  projectId: NarrativeId;
  status: 'proposed';
  changeSet: NarrativeChangeSet;
  evidence: EvidenceReference[];
  provenance: Provenance;
}

export interface NarrativeProjection {
  projectId: NarrativeId;
  through: NarrativePosition;
  facts: NarrativeFact[];
  states: NarrativeState[];
  awareness: Awareness[];
  knowledge: Knowledge[];
  beliefs: Belief[];
  relationships: RelationshipState[];
}
