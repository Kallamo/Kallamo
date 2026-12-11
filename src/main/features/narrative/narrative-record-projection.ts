import type { At, EventPageResult } from '@kallamo/umwelt' with { 'resolution-mode': 'import' };
import type Database from 'better-sqlite3';
import { propositionIdentity } from '../../../narrative/narrative-taxonomy';
import { NarrativeWorld, STORY_AXIS } from './umwelt/narrative-world';
import { loadStoryRecords, projectStoryRecord, type ProjectedRecordType, type ProjectedRow, type ProjectedStoryRecord } from './umwelt/story-projection';
import { StoryReader } from './umwelt/story-reader';

/** Observations live on the Knowledge tab only; the narrative readers never ask for them. */
export type NarrativeRecordType = Exclude<ProjectedRecordType, 'observation'>;
export type NarrativeRecordRow = Omit<ProjectedRow, 'record_type'> & { record_type: NarrativeRecordType };

export interface ProjectedNarrativeRecord {
  row: NarrativeRecordRow;
  payload: Record<string, unknown>;
  interpreter: ReturnType<typeof interpreterOf>;
}

export interface LoadCurrentNarrativeRecordsInput {
  workspaceId: string;
  recordTypes: NarrativeRecordType[];
  subjectIds?: string[];
}

/** The current records of a workspace's story, in the shape narrative payloads have always had. */
export function loadCurrentNarrativeRecords(
  db: Database.Database,
  input: LoadCurrentNarrativeRecordsInput
): ProjectedNarrativeRecord[] {
  const world = NarrativeWorld.of(db, input.workspaceId);
  if (!world.exists()) return [];
  return loadStoryRecords(world, { recordTypes: input.recordTypes, ...(input.subjectIds ? { subjectIds: input.subjectIds } : {}) })
    .map(record => ({ row: record.row as NarrativeRecordRow, payload: record.payload, interpreter: interpreterOf(record) }));
}

/**
 * The position of the story as it stands, on the scale record positions use. The journal's own
 * count is kept as a floor, for a workspace that has a journal but no story file yet.
 */
export function currentNarrativeSequence(db: Database.Database, workspaceId: string): number {
  const hasJournal = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'narrative_events'").get();
  const journal = hasJournal ? (db.prepare(`
    SELECT COALESCE(MAX(narrative_sequence), 0) AS sequence FROM narrative_events WHERE workspace_id = ?
  `).get(workspaceId) as { sequence: number }).sequence : 0;
  const world = NarrativeWorld.of(db, workspaceId);
  if (!world.exists()) return journal;
  const reader = new StoryReader(world);
  const timelineId = reader.timelineId();
  const main = reader.timeline('main').maxTick;
  return Math.max(journal, main, timelineId === 'main' ? main : reader.timeline(timelineId).maxTick);
}

/** Records one holder keeps, Knowledge-tab observations included. */
export function loadSubjectRecords(db: Database.Database, workspaceId: string, subjectId: string, at?: At): ProjectedStoryRecord[] {
  const world = NarrativeWorld.of(db, workspaceId);
  if (!world.exists()) return [];
  return loadStoryRecords(world, { recordTypes: ['observation', 'knowledge', 'belief', 'memory'], subjectIds: [subjectId], ...(at ? { at } : {}) });
}

export interface FactHolder {
  subjectId: string;
  recordId: string;
  kind: 'knowledge' | 'belief' | 'observation';
  negated: boolean;
}

/**
 * Who holds a Fact: a record that cites it, or a holder's own statement of the same proposition.
 * What someone is thought to hold is left out; that is a belief about a person, not the Fact.
 */
export function loadFactHolders(
  db: Database.Database,
  workspaceId: string,
  factIds: string[],
  proposition: { subjectId?: unknown; predicate?: unknown; object?: unknown } | null
): FactHolder[] {
  const world = NarrativeWorld.of(db, workspaceId);
  if (!world.exists()) return [];
  const ids = new Set(factIds.filter(Boolean));
  const identity = proposition ? propositionIdentity(proposition.subjectId, proposition.predicate, proposition.object) : null;
  const holders: FactHolder[] = [];
  for (const record of loadStoryRecords(world, { recordTypes: ['knowledge', 'belief', 'observation'] })) {
    const payload = record.payload as Record<string, any>;
    if (payload.heldById) continue;
    const cites = Array.isArray(payload.factIds) && payload.factIds.some((id: unknown) => ids.has(String(id)));
    const stated = record.row.record_type !== 'observation' && identity && payload.proposition
      && propositionIdentity(payload.proposition.subjectId, payload.proposition.predicate, payload.proposition.object) === identity;
    if (!cites && !stated) continue;
    holders.push({
      subjectId: record.row.subject_id,
      recordId: record.row.record_id,
      kind: record.row.record_type as FactHolder['kind'],
      negated: Boolean(payload.negated)
    });
  }
  return holders;
}

/**
 * The story minute of the earliest event that wrote one of a holder's current records.
 * Null when the clock never placed one.
 */
export function firstSubjectStoryMinute(db: Database.Database, workspaceId: string, subjectId: string): number | null {
  const minutes = [...subjectRecordStoryMinutes(db, workspaceId, subjectId).values()];
  return minutes.length ? Math.min(...minutes) : null;
}

/**
 * The story minute of the event that wrote each of a subject's records, by record id. Every turn sits
 * on the story clock, so this dates a statement that carries no day of its own.
 */
export function subjectRecordStoryMinutes(db: Database.Database, workspaceId: string, subjectId: string, at?: At): Map<string, number> {
  const result = new Map<string, number>();
  const world = NarrativeWorld.of(db, workspaceId);
  if (!world.exists()) return result;
  const recordsByEvent = new Map<string, string[]>();
  for (const record of loadSubjectRecords(db, workspaceId, subjectId, at)) {
    const eventId = record.record.eventId;
    if (!eventId) continue;
    recordsByEvent.set(eventId, [...(recordsByEvent.get(eventId) ?? []), record.row.record_id]);
  }
  if (!recordsByEvent.size) return result;
  const timelineId = new StoryReader(world).timelineId();
  let cursor: string | undefined;
  do {
    const page = world.call<EventPageResult>('timeline', { timelineId, page: { limit: 500, ...(cursor ? { cursor } : {}) } });
    for (const event of page.items) {
      const minute = event.on?.[STORY_AXIS];
      if (typeof minute !== 'number') continue;
      for (const recordId of recordsByEvent.get(event.id) ?? []) result.set(recordId, minute);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return result;
}

/** Every current Fact of the story. */
export function loadStoryFacts(db: Database.Database, workspaceId: string): ProjectedStoryRecord[] {
  const world = NarrativeWorld.of(db, workspaceId);
  if (!world.exists()) return [];
  return loadStoryRecords(world, { recordTypes: ['fact'] });
}

/** The current bond from one entity to another along a dimension, if the story has one. */
export function loadStoryRelationship(db: Database.Database, workspaceId: string, sourceId: string, targetId: string, dimension = 'overall'): ProjectedStoryRecord | null {
  const world = NarrativeWorld.of(db, workspaceId);
  if (!world.exists() || !world.ensureEntities([sourceId]).has(sourceId)) return null;
  const record = new StoryReader(world).dispositions(sourceId, { target: targetId })
    .find(item => item.kind === 'disposition' && item.dimension.toLowerCase() === dimension.toLowerCase());
  return record ? projectStoryRecord(record) : null;
}

/** How a story record came to be, for a record whose journal row is gone or never existed. */
export function interpreterOf(record: ProjectedStoryRecord): 'model' | 'user' | 'deterministic' | 'import' {
  const origin = record.record.provenance?.origin as { kind?: string } | undefined;
  if (origin?.kind === 'model') return 'model';
  if (origin?.kind === 'human') return 'user';
  if (origin?.kind === 'import') return 'import';
  return 'deterministic';
}

/** The journal event a story event belongs to: an edit of an occurrence is written as `<event>@<revision>`. */
export function journalEventId(storyEventId: string): string {
  const at = storyEventId.lastIndexOf('@');
  return at > 0 ? storyEventId.slice(0, at) : storyEventId;
}
