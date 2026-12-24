import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { NARRATIVE_CONTRACT_VERSION, type NarrativeOperation, type NarrativeProposal, type Proposition, type RelationshipState, type WorldDay } from '../../../narrative/contracts';
import { validateNarrativeOperation } from '../../../narrative/validation';
import { isProseStatement, normalizeKnowledgeCategory, propositionIdentity, statementKey } from '../../../narrative/narrative-taxonomy';
import { isDailyLimited, limitRelationshipChange, type RelationshipImpact, type RelationshipTable } from '../../../narrative/relationship-bands';
import { NarrativeEventLedgerRepository, type NarrativeEventLedgerRecord } from '../../../narrative/ledger';
import { createWorldbuildKnowledgeService, type WorldbuildKnowledgeService } from '../worldbuild/knowledge-service';
import { NarrativeWorld } from './umwelt/narrative-world';
import { writeLedgerRecord } from './umwelt/story-journal';
import { MIN_MEMORY_SALIENCE } from './memory-relevance';
import { HOLDS_PREDICATE, type StoryChecks } from './umwelt/story-writer';
import { kindOf, metadataOf, objectOf, StoryReader } from './umwelt/story-reader';
import {
  reviewExtractedOperations,
  type ExtractedNarrativeEvent,
  type ExtractedNarrativeOperation,
  type QualityReview
} from './narrative-quality';
import type { RoleplayUpdatePolicy } from './roleplay-system';

export type { ExtractedNarrativeEvent, ExtractedNarrativeOperation } from './narrative-quality';

export interface CreateEventInput {
  workspaceId: string;
  originId: string;
  sceneId?: string;
  locationId?: string;
  interpreterId: string;
  event: ExtractedNarrativeEvent;
  allowedEntityIds: Set<string>;
  originType?: 'chat-message' | 'writing-document' | 'world-action' | 'worldbuild-update' | 'import';
  promptVersion?: string;
  forceReview?: boolean;
  updatePolicy?: RoleplayUpdatePolicy;
  provenanceInterpreter?: 'model' | 'user';
  autoApplyAll?: boolean;
  excludedRelationshipSourceIds?: Set<string>;
  /** Where in the world's time the turn happened; read from its frame or the clock when absent. */
  storyMinute?: number | null;
}

export interface CreateEventResult {
  record?: NarrativeEventLedgerRecord;
  decision?: 'automatic' | 'review';
  skipped?: string;
  /** Operations the quality gate refused, so a turn can explain itself in diagnostics. */
  rejections?: QualityReview['rejections'];
  /** What each relationship change asked for and where the limits left it. */
  relationshipNotes?: RelationshipNote[];
  /** Secrets this event spread and tellings the story had no record behind. */
  storyChecks?: StoryChecks;
}

export interface RelationshipNote {
  sourceEntityId: string;
  targetEntityId: string;
  cause: string | null;
  impact: RelationshipImpact;
  from: number | null;
  requested: number;
  /** The value stored, or null when the change did not apply. */
  applied: number | null;
  table: RelationshipTable;
  reason?: 'no-change' | 'first-impression-on-existing' | 'cause-stops-here' | 'daily-limit';
}

export interface NarrativeStateMetric {
  workspaceId: string;
  originId: string;
  triageInputTokens: number;
  triageOutputTokens: number;
  deepInputTokens: number;
  deepOutputTokens: number;
  deepAnalysis: boolean;
  proposalCount: number;
  elapsedMs: number;
  recordedAt: number;
}

/** A turn's story pass, queued behind its state pass. */
export interface NarrativeStoryJob {
  workspaceId: string;
  originId: string;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'skipped';
  handoff: Record<string, unknown>;
  error: string | null;
  attempts: number;
}

/** Runs of a story pass before a failed turn waits for a reprocess by hand. */
export const STORY_PASS_MAX_ATTEMPTS = 3;

export interface NarrativeStateJob {
  workspaceId: string;
  originId: string;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'skipped';
  error: string | null;
  updatedAt: number;
}

const AUTO_CONFIDENCE = 0.9;
const REFUSED_REASONS = new Set(['not-a-holder', 'unknown-entity', 'unsupported']);
const MIN_KNOWLEDGE_CONFIDENCE = 0.8;
interface RelationshipBaseline { exists: boolean; value: number }

interface RelationshipContext {
  baseline: (sourceId: string, targetId: string, dimension: string) => RelationshipBaseline;
  /** The story day of the turn, when it has one; the daily limits count on it. */
  storyDay: WorldDay | null;
  causeUsedOn: (sourceId: string, targetId: string, cause: string, day: WorldDay) => boolean;
  notes: RelationshipNote[];
}

export class NarrativeStateSystem {
  private readonly ledger: NarrativeEventLedgerRepository;
  private readonly knowledgeCards: WorldbuildKnowledgeService;

  constructor(private readonly db: Database.Database) {
    this.ledger = new NarrativeEventLedgerRepository(db);
    this.knowledgeCards = createWorldbuildKnowledgeService(db);
  }

  beginJob(workspaceId: string, originId: string): 'started' | 'complete' {
    const existing = this.db.prepare('SELECT status FROM narrative_state_jobs WHERE workspace_id = ? AND origin_id = ?').get(workspaceId, originId) as { status: string } | undefined;
    if (existing?.status === 'completed' || existing?.status === 'skipped') return 'complete';
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO narrative_state_jobs (workspace_id, origin_id, status, created_at, updated_at)
      VALUES (?, ?, 'processing', ?, ?)
      ON CONFLICT(workspace_id, origin_id) DO UPDATE SET status = 'processing', error_message = NULL, updated_at = excluded.updated_at
    `).run(workspaceId, originId, now, now);
    this.db.prepare(`
      INSERT INTO narrative_origin_lifecycle (workspace_id, origin_id, status, replacement_origin_id, updated_at)
      VALUES (?, ?, 'active', NULL, ?)
      ON CONFLICT(workspace_id, origin_id) DO UPDATE SET status = 'active', replacement_origin_id = NULL, updated_at = excluded.updated_at
    `).run(workspaceId, originId, now);
    return 'started';
  }

  finishJob(workspaceId: string, originId: string, status: 'completed' | 'failed' | 'skipped', details: { deepAnalysis?: boolean; fingerprint?: string; inputTokens?: number; outputTokens?: number; error?: string } = {}): void {
    this.db.prepare(`
      UPDATE narrative_state_jobs SET status = ?, deep_analysis = ?, event_fingerprint = ?,
        input_tokens = ?, output_tokens = ?, error_message = ?, updated_at = ?
      WHERE workspace_id = ? AND origin_id = ?
    `).run(status, details.deepAnalysis ? 1 : 0, details.fingerprint ?? null, details.inputTokens ?? 0, details.outputTokens ?? 0, details.error ?? null, Date.now(), workspaceId, originId);
  }

  queueStory(workspaceId: string, originId: string, handoff: Record<string, unknown>): void {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO narrative_story_jobs (workspace_id, origin_id, status, handoff_json, created_at, updated_at)
      VALUES (?, ?, 'queued', ?, ?, ?)
      ON CONFLICT(workspace_id, origin_id) DO UPDATE SET status = 'queued', handoff_json = excluded.handoff_json,
        attempts = 0, error_message = NULL, updated_at = excluded.updated_at
      WHERE narrative_story_jobs.status NOT IN ('completed', 'skipped')
    `).run(workspaceId, originId, JSON.stringify(handoff), now, now);
  }

  getStory(workspaceId: string, originId: string): NarrativeStoryJob | null {
    if (!this.hasTable('narrative_story_jobs')) return null;
    const row = this.db.prepare('SELECT * FROM narrative_story_jobs WHERE workspace_id = ? AND origin_id = ?')
      .get(workspaceId, originId) as Record<string, unknown> | undefined;
    return row ? storyJob(row) : null;
  }

  /**
   * The oldest story pass still to run. A pass left processing by a closed app runs again, and a
   * failed one too until it has used its attempts, so a dropped connection does not leave a gap.
   */
  nextQueuedStory(workspaceId: string, skippedOriginIds: string[] = []): NarrativeStoryJob | null {
    if (!this.hasTable('narrative_story_jobs')) return null;
    const rows = this.db.prepare(`
      SELECT * FROM narrative_story_jobs
      WHERE workspace_id = ?
        AND (status = 'queued' OR (status IN ('processing', 'failed') AND attempts < ?))
      ORDER BY created_at, origin_id
    `).all(workspaceId, STORY_PASS_MAX_ATTEMPTS) as Array<Record<string, unknown>>;
    const skipped = new Set(skippedOriginIds);
    const row = rows.find(candidate => !skipped.has(String(candidate.origin_id)));
    return row ? storyJob(row) : null;
  }

  /** Story passes that used all their attempts: only a reprocess by hand records them now. */
  listStalledStories(workspaceId: string): NarrativeStoryJob[] {
    if (!this.hasTable('narrative_story_jobs')) return [];
    const rows = this.db.prepare(`
      SELECT * FROM narrative_story_jobs
      WHERE workspace_id = ? AND status IN ('processing', 'failed') AND attempts >= ?
      ORDER BY created_at, origin_id
    `).all(workspaceId, STORY_PASS_MAX_ATTEMPTS) as Array<Record<string, unknown>>;
    return rows.map(storyJob);
  }

  beginStory(workspaceId: string, originId: string): void {
    this.db.prepare("UPDATE narrative_story_jobs SET status = 'processing', attempts = attempts + 1, error_message = NULL, updated_at = ? WHERE workspace_id = ? AND origin_id = ?")
      .run(Date.now(), workspaceId, originId);
  }

  finishStory(workspaceId: string, originId: string, status: 'completed' | 'failed' | 'skipped', details: { inputTokens?: number; outputTokens?: number; error?: string } = {}): void {
    this.db.prepare(`
      UPDATE narrative_story_jobs SET status = ?, input_tokens = ?, output_tokens = ?, error_message = ?, updated_at = ?
      WHERE workspace_id = ? AND origin_id = ?
    `).run(status, details.inputTokens ?? 0, details.outputTokens ?? 0, details.error ?? null, Date.now(), workspaceId, originId);
  }

  /** Whether the turn still stands: a reply deleted, reverted or replaced has nothing to record. */
  isOriginActive(workspaceId: string, originId: string): boolean {
    const row = this.db.prepare('SELECT status FROM narrative_origin_lifecycle WHERE workspace_id = ? AND origin_id = ?')
      .get(workspaceId, originId) as { status: string } | undefined;
    return !row || row.status === 'active';
  }

  createEvent(input0: CreateEventInput): CreateEventResult {
    const notes: RelationshipNote[] = [];
    const result = this.createEventWithNotes(input0, notes);
    return notes.length ? { ...result, relationshipNotes: notes } : result;
  }

  private createEventWithNotes(input0: CreateEventInput, notes: RelationshipNote[]): CreateEventResult {
    if (!applyEverything(input0) && (input0.provenanceInterpreter ?? 'model') === 'model' && input0.updatePolicy === 'manual') {
      return { skipped: 'manual-policy' };
    }
    // An entity merged or deleted while the analysis was running: the ids it names are resolved
    // against the world as it is now, so nothing is written about an entity that is gone.
    const proposed = this.withParticipatingWitnesses(this.resolveEntityIdentity(input0));
    // Gated before anything is written, so a turn of pure chatter never reaches the ledger.
    const review = reviewExtractedOperations(proposed.event.operations, {
      modelAuthored: isModelAuthored(proposed),
      eventConfidence: Number(proposed.event.confidence) || 0,
      applyEverything: applyEverything(input0)
    });
    if (!review.operations.length) {
      return { skipped: 'no-durable-operations', ...rejected(review) };
    }
    // Fingerprinting the gated event lets a regeneration that differs only in chatter match.
    const input: CreateEventInput = { ...proposed, event: { ...proposed.event, operations: review.operations } };
    const fingerprint = fingerprintEvent(input.workspaceId, input.originId, input.event);
    if (this.ledger.get(input.workspaceId, `evt_${fingerprint}`)) {
      return { skipped: 'duplicate', ...rejected(review) };
    }
    const operations = deduplicateOperations(buildOperations(
      input,
      fingerprint,
      {
        baseline: (sourceId, targetId, dimension) => this.currentRelationshipBaseline(input.workspaceId, sourceId, targetId, dimension),
        storyDay: (input.originType ?? 'chat-message') === 'chat-message' ? this.storyDay(input.workspaceId, input.originId) : null,
        causeUsedOn: (sourceId, targetId, cause, day) => this.relationshipCauseUsedOn(input.workspaceId, sourceId, targetId, cause, day),
        notes
      },
      (subjectId, targetId) => this.hasAwareness(input.workspaceId, subjectId, targetId)
    )
      .map(operation => this.datedMemory(input, operation))
      .filter(isValidNarrativeOperation)
      .filter(operation => !this.isDuplicateOperation(input.workspaceId, operation)));
    if (!operations.length) return { skipped: 'no-valid-operations', ...rejected(review) };
    const eventId = `evt_${fingerprint}`;
    const evidenceId = `evidence_${fingerprint}`;
    const participants = unique(input.event.participantIds).filter(id => input.allowedEntityIds.has(id));
    if (!participants.length) return { skipped: 'no-valid-participants' };

    const decision = applyEverything(input)
      ? 'automatic'
      : input.forceReview || input.updatePolicy === 'review' || requiresReview(input.event)
        ? 'review'
        : 'automatic';
    const proposal: NarrativeProposal = {
      contractVersion: NARRATIVE_CONTRACT_VERSION,
      id: `proposal_${fingerprint}`,
      projectId: input.workspaceId,
      status: 'proposed',
      changeSet: {
        id: `changes_${fingerprint}`,
        event: {
          id: eventId,
          type: input.event.type,
          description: input.event.description.trim(),
          participants: participants.map(entityId => ({
            entityId,
            role: input.event.participants?.find(participant => participant.entityId === entityId)?.role?.trim() || 'involved'
          })),
          position: { sequence: this.nextSequence(input.workspaceId), timestamp: new Date().toISOString() },
          evidenceIds: [evidenceId],
          ...(input.sceneId ? { sceneId: input.sceneId } : {}),
          ...(input.locationId ? { locationId: input.locationId } : {})
        },
        operations
      },
      evidence: [{ id: evidenceId, originType: input.originType ?? 'chat-message', originId: input.originId, excerpt: input.event.excerpt.trim().slice(0, 500) }],
      provenance: { interpreter: input.provenanceInterpreter ?? 'model', interpreterId: input.interpreterId, promptVersion: input.promptVersion ?? 'narrative-state-v1', schemaVersion: NARRATIVE_CONTRACT_VERSION, createdAt: new Date().toISOString() }
    };
    // The proposal and its application land together, so a failed story write leaves no orphan proposal.
    return this.db.transaction((): CreateEventResult => {
      const record = this.ledger.save(proposal);
      if (decision !== 'automatic') return { record, decision };
      const applied = this.apply(record, null, true, input.storyMinute);
      return { record: applied.record, decision, ...(hasChecks(applied.checks) ? { storyChecks: applied.checks } : {}) };
    })();
  }

  listEvents(workspaceId: string): NarrativeEventLedgerRecord[] {
    return this.ledger.list(workspaceId).filter(record => {
      const row = this.db.prepare(`
        SELECT lifecycle.status
        FROM narrative_event_evidence evidence
        LEFT JOIN narrative_origin_lifecycle lifecycle
          ON lifecycle.workspace_id = evidence.workspace_id AND lifecycle.origin_id = evidence.origin_id
        WHERE evidence.workspace_id = ? AND evidence.event_id = ? AND evidence.ordinal = 0
      `).get(workspaceId, record.proposal.changeSet.event.id) as { status: string | null } | undefined;
      return !row?.status || row.status === 'active';
    });
  }

  getEvent(workspaceId: string, eventId: string): NarrativeEventLedgerRecord | undefined {
    return this.ledger.get(workspaceId, eventId);
  }

  resolveEvent(workspaceId: string, eventId: string, decision: 'approved' | 'rejected'): NarrativeEventLedgerRecord | undefined {
    const record = this.ledger.get(workspaceId, eventId);
    if (!record || record.status !== 'proposed') return record;
    if (decision === 'rejected') return this.ledger.setStatus(workspaceId, eventId, 'rejected', new Date().toISOString());
    return this.apply(record, null, false).record;
  }

  resolveEventOperations(
    workspaceId: string,
    eventId: string,
    input: { approvedOperationIds: string[]; rejectedOperationIds: string[] }
  ): NarrativeEventLedgerRecord | undefined {
    const record = this.ledger.get(workspaceId, eventId);
    if (!record || record.status !== 'proposed') return record;
    const operationIds = new Set(record.proposal.changeSet.operations.map(operation => operation.id));
    const approved = unique(input.approvedOperationIds).filter(id => operationIds.has(id));
    const hiddenLegacy = record.proposal.changeSet.operations
      .filter(operation => operation.type === 'record-observation')
      .map(operation => operation.id);
    const rejected = unique([...input.rejectedOperationIds, ...hiddenLegacy]).filter(id => operationIds.has(id));
    if (approved.length + rejected.length !== operationIds.size) throw new Error('Every review item must be approved or rejected.');
    if (approved.some(id => rejected.includes(id))) throw new Error('A review item cannot be both approved and rejected.');
    const decidedAt = new Date().toISOString();
    return this.db.transaction(() => {
      const saveDecision = this.db.prepare(`
        INSERT INTO narrative_operation_reviews
          (workspace_id, event_id, operation_id, decision, decided_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const id of approved) saveDecision.run(workspaceId, eventId, id, 'approved', decidedAt);
      for (const id of rejected) saveDecision.run(workspaceId, eventId, id, 'rejected', decidedAt);
      if (!approved.length) return this.ledger.setStatus(workspaceId, eventId, 'rejected', decidedAt);
      return this.apply(record, approved, false).record;
    })();
  }

  recordMetric(metric: NarrativeStateMetric): void {
    this.db.prepare(`
      INSERT INTO narrative_state_metrics (workspace_id, origin_id, triage_input_tokens, triage_output_tokens, deep_input_tokens, deep_output_tokens, deep_analysis, proposal_count, elapsed_ms, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, origin_id) DO UPDATE SET triage_input_tokens = excluded.triage_input_tokens,
        triage_output_tokens = excluded.triage_output_tokens, deep_input_tokens = excluded.deep_input_tokens,
        deep_output_tokens = excluded.deep_output_tokens, deep_analysis = excluded.deep_analysis,
        proposal_count = excluded.proposal_count, elapsed_ms = excluded.elapsed_ms, recorded_at = excluded.recorded_at
    `).run(metric.workspaceId, metric.originId, metric.triageInputTokens, metric.triageOutputTokens, metric.deepInputTokens, metric.deepOutputTokens, metric.deepAnalysis ? 1 : 0, metric.proposalCount, metric.elapsedMs, metric.recordedAt);
  }

  listMetrics(workspaceId: string, limit = 100): NarrativeStateMetric[] {
    const rows = this.db.prepare('SELECT * FROM narrative_state_metrics WHERE workspace_id = ? ORDER BY recorded_at DESC LIMIT ?').all(workspaceId, limit) as Record<string, number | string>[];
    return rows.map(row => ({ workspaceId: String(row.workspace_id), originId: String(row.origin_id), triageInputTokens: Number(row.triage_input_tokens), triageOutputTokens: Number(row.triage_output_tokens), deepInputTokens: Number(row.deep_input_tokens), deepOutputTokens: Number(row.deep_output_tokens), deepAnalysis: Boolean(row.deep_analysis), proposalCount: Number(row.proposal_count), elapsedMs: Number(row.elapsed_ms), recordedAt: Number(row.recorded_at) }));
  }

  listJobs(workspaceId: string, limit = 50): NarrativeStateJob[] {
    const rows = this.db.prepare(`
      SELECT workspace_id, origin_id, status, error_message, updated_at
      FROM narrative_state_jobs
      WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT ?
    `).all(workspaceId, limit) as Array<Record<string, unknown>>;
    return rows.map(row => ({
      workspaceId: String(row.workspace_id),
      originId: String(row.origin_id),
      status: String(row.status) as NarrativeStateJob['status'],
      error: row.error_message ? String(row.error_message) : null,
      updatedAt: Number(row.updated_at)
    }));
  }

  private nextSequence(workspaceId: string): number {
    const row = this.db.prepare('SELECT MAX(narrative_sequence) AS value FROM narrative_events WHERE workspace_id = ?').get(workspaceId) as { value: number | null };
    return (row.value ?? 0) + 1;
  }

  /** Follows merges and drops entities that no longer exist, for both the event and its allowed ids. */
  private resolveEntityIdentity(input: CreateEventInput): CreateEventInput {
    // Without the registry there is nothing to resolve against, and the caller's ids stand.
    if (!this.hasTable('entities')) return input;
    const redirects = this.hasTable('entity_redirects')
      ? (this.db.prepare('SELECT from_id, to_id FROM entity_redirects WHERE workspace_id = ?').all(input.workspaceId) as Array<{ from_id: string; to_id: string }>)
      : [];
    const existing = new Set((this.db.prepare('SELECT id FROM entities WHERE workspaceId = ?').all(input.workspaceId) as Array<{ id: string }>)
      .map(row => row.id));
    const allowedEntityIds = new Set<string>();
    const redirected = new Map(redirects.map(row => [row.from_id, row.to_id] as const));
    for (const id of input.allowedEntityIds) {
      const current = redirected.get(id) ?? id;
      if (existing.has(current)) allowedEntityIds.add(current);
    }
    const event = redirects.length
      ? JSON.parse(redirects.reduce(
          (text, row) => text.split(JSON.stringify(row.from_id)).join(JSON.stringify(row.to_id)),
          JSON.stringify(input.event)
        )) as ExtractedNarrativeEvent
      : input.event;
    return { ...input, event, allowedEntityIds };
  }

  // A turn's memory and fact date from the story day of that turn. Update entities reads the story so far,
  // so its memories take the current day; its facts are lore and hold from no day.
  private datedMemory(input: CreateEventInput, operation: NarrativeOperation): NarrativeOperation {
    const dated = operation.type === 'record-memory' ? operation.memory.occurredOn
      : operation.type === 'assert-fact' ? operation.fact.occurredOn
        : true;
    if (dated) return operation;
    const origin = input.originType ?? 'chat-message';
    if (origin !== 'chat-message' && !(origin === 'worldbuild-update' && operation.type === 'record-memory')) return operation;
    const occurredOn = this.storyDay(input.workspaceId, input.originId);
    if (!occurredOn) return operation;
    if (operation.type === 'record-memory') return { ...operation, memory: { ...operation.memory, occurredOn } };
    if (operation.type === 'assert-fact') return { ...operation, fact: { ...operation.fact, occurredOn } };
    return operation;
  }

  private storyDay(workspaceId: string, originId: string): WorldDay | null {
    const frame = this.hasTable('roleplay_message_frames')
      ? this.db.prepare('SELECT start_json FROM roleplay_message_frames WHERE workspace_id = ? AND origin_id = ?')
        .get(workspaceId, originId) as { start_json: string } | undefined
      : undefined;
    const clock = !frame && this.hasTable('roleplay_time_state')
      ? this.db.prepare('SELECT position_json FROM roleplay_time_state WHERE workspace_id = ?')
        .get(workspaceId) as { position_json: string } | undefined
      : undefined;
    const position = (frame ? parseJson(frame.start_json)?.position : clock ? parseJson(clock.position_json) : null) as Record<string, unknown> | null | undefined;
    if (!position || typeof position.eraId !== 'string') return null;
    const day = { eraId: position.eraId, year: Number(position.year), month: Number(position.month), day: Number(position.day) };
    return [day.year, day.month, day.day].every(value => Number.isInteger(value) && value >= 1) ? day : null;
  }

  private hasTable(table: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  }

  // The Worldbuild link is what the analysis is shown and what a person edits by hand, and every
  // applied change writes it, so it is the current value. The ledger only answers for dimensions
  // a link does not carry, newest by when it was applied: imported records arrive out of order.
  private currentRelationshipBaseline(workspaceId: string, sourceId: string, targetId: string, dimension: string): RelationshipBaseline {
    const linked = this.linkedRelationshipValue(workspaceId, sourceId, targetId);
    if (dimension.toLowerCase() === 'overall' && linked.value !== null) return { exists: true, value: linked.value };
    const world = NarrativeWorld.of(this.db, workspaceId);
    const current = world.exists()
      ? new StoryReader(world).dispositions(sourceId, { target: targetId })
        .find(record => record.kind === 'disposition' && record.dimension.toLowerCase() === dimension.toLowerCase())
      : undefined;
    if (current?.kind === 'disposition') {
      const value = Number(current.value);
      return { exists: true, value: Number.isFinite(value) ? Math.max(-100, Math.min(100, value)) : 0 };
    }
    return linked.found ? { exists: true, value: linked.value ?? 0 } : { exists: false, value: 0 };
  }

  private linkedRelationshipValue(workspaceId: string, sourceId: string, targetId: string): { found: boolean; value: number | null } {
    const link = this.db.prepare(`
      SELECT metadata_json FROM entity_links
      WHERE workspaceId = ? AND fromId = ? AND relType = 'related_to' AND toId = ?
      ORDER BY createdAt LIMIT 1
    `).get(workspaceId, sourceId, targetId) as { metadata_json: string | null } | undefined;
    if (!link) return { found: false, value: null };
    try {
      const value = Number((JSON.parse(link.metadata_json || '{}') as { value?: number }).value);
      return { found: true, value: Number.isFinite(value) ? Math.max(-100, Math.min(100, value)) : null };
    } catch {
      return { found: true, value: null };
    }
  }

  /** Whether this cause already moved this pair on this day of the story, read from what the journal applied. */
  private relationshipCauseUsedOn(workspaceId: string, sourceId: string, targetId: string, cause: string, day: WorldDay): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM narrative_events events, json_each(events.operations_json) operation
      LEFT JOIN narrative_event_evidence evidence
        ON evidence.workspace_id = events.workspace_id AND evidence.event_id = events.event_id AND evidence.ordinal = 0
      LEFT JOIN narrative_origin_lifecycle lifecycle
        ON lifecycle.workspace_id = events.workspace_id AND lifecycle.origin_id = evidence.origin_id
      WHERE events.workspace_id = ? AND events.status = 'approved'
        AND json_extract(operation.value, '$.type') = 'set-relationship'
        AND json_extract(operation.value, '$.relationship.sourceEntityId') = ?
        AND json_extract(operation.value, '$.relationship.targetEntityId') = ?
        AND json_extract(operation.value, '$.relationship.cause') = ?
        AND json_extract(operation.value, '$.relationship.occurredOn.eraId') = ?
        AND json_extract(operation.value, '$.relationship.occurredOn.year') = ?
        AND json_extract(operation.value, '$.relationship.occurredOn.month') = ?
        AND json_extract(operation.value, '$.relationship.occurredOn.day') = ?
        AND COALESCE(lifecycle.status, 'active') = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM narrative_operation_reviews reviews
          WHERE reviews.workspace_id = events.workspace_id AND reviews.event_id = events.event_id
            AND reviews.operation_id = json_extract(operation.value, '$.id') AND reviews.decision = 'rejected'
        )
      LIMIT 1
    `).get(workspaceId, sourceId, targetId, cause, day.eraId, day.year, day.month, day.day));
  }

  /**
   * Something seen first-hand is seen by every participant of the event who was in the scene,
   * so one the interpreter forgot still holds it. Someone only nearby or observing is left out.
   */
  private withParticipatingWitnesses(input: CreateEventInput): CreateEventInput {
    if (!isModelAuthored(input) || !input.sceneId) return input;
    const sceneParticipants = new Set((this.db.prepare(`
      SELECT entity_id AS entityId FROM narrative_scene_participants WHERE workspace_id = ? AND scene_id = ?
    `).all(input.workspaceId, input.sceneId) as Array<{ entityId: string }>).map(row => row.entityId));
    const witnesses = unique(input.event.participantIds)
      .filter(id => sceneParticipants.has(id) && input.allowedEntityIds.has(id));
    if (witnesses.length < 2) return input;
    const statement = (operation: Extract<ExtractedNarrativeOperation, { type: 'knowledge' }>) => JSON.stringify([
      operation.proposition.subjectId, operation.proposition.predicate, operation.proposition.object
    ]);
    const held = new Set(input.event.operations.flatMap(operation => (
      operation.type === 'knowledge' ? [`${operation.subjectId}\u0000${statement(operation)}`] : []
    )));
    const additions: ExtractedNarrativeOperation[] = [];
    for (const operation of input.event.operations) {
      if (operation.type !== 'knowledge' || (operation.acquisition !== 'participant' && operation.acquisition !== 'witness')) continue;
      if (!witnesses.includes(operation.subjectId)) continue;
      for (const witness of witnesses) {
        const key = `${witness}\u0000${statement(operation)}`;
        if (held.has(key)) continue;
        held.add(key);
        const { entryId: _entryId, supersedesId: _supersedesId, ...rest } = operation as typeof operation & { entryId?: string; supersedesId?: string };
        additions.push({ ...rest, subjectId: witness });
      }
    }
    return additions.length ? { ...input, event: { ...input.event, operations: [...input.event.operations, ...additions] } } : input;
  }

  private hasAwareness(workspaceId: string, subjectId: string, targetId: string): boolean {
    return this.knowledgeCards.getCard(workspaceId, subjectId, targetId)?.status === 'active';
  }

  /** Keyed on the statement, not the predicate or acquisition, which the interpreter rewrites between turns. */
  private isDuplicateOperation(workspaceId: string, operation: NarrativeOperation): boolean {
    // A correction or an ending is about a record that is there by definition.
    if (endsOrRevises(operation)) return false;
    const world = NarrativeWorld.of(this.db, workspaceId);
    if (!world.exists()) return false;
    const reader = new StoryReader(world);
    if (operation.type === 'assert-fact') {
      // Occurrences are left to the occurrence service, which owns their lifecycle.
      if (normalizeText(operation.fact.proposition.predicate) === 'recorded-occurrence') return false;
      const key = propositionKey(operation.fact.proposition);
      return reader.facts({ subject: operation.fact.proposition.subjectId })
        .some(record => record.kind === 'fact' && propositionIdentity(record.claim.subject, record.claim.predicate, objectOf(record.claim)) === key);
    }
    if (operation.type === 'record-memory') {
      const summary = statementKey(operation.memory.summary);
      return reader.holdings(operation.memory.subjectId, { predicate: 'memory' })
        .some(item => kindOf(item.record) === 'memory' && item.record.kind === 'holding' && statementKey(item.record.text ?? '') === summary);
    }
    if (operation.type !== 'grant-knowledge' && operation.type !== 'set-belief') return false;
    const kind = operation.type === 'grant-knowledge' ? 'knowledge' : 'belief';
    const payload = operation.type === 'grant-knowledge' ? operation.knowledge : operation.belief;
    const key = propositionKey(payload.proposition);
    // Held the other way round, or as a suspicion instead of a belief, it is a change, not a repeat.
    const polarity = payload.negated !== true;
    const suspected = operation.type === 'set-belief' && operation.belief.attitude === 'suspects';
    const sameStance = (record: { claim: { polarity: boolean }; attitude: string }) =>
      record.claim.polarity === polarity && (record.attitude === 'suspects') === suspected;
    const heldById = operation.type === 'set-belief' ? operation.belief.heldById : undefined;
    if (heldById) {
      return reader.holdings(payload.subjectId, { about: heldById, predicate: HOLDS_PREDICATE })
        .some(item => item.record.kind === 'holding' && sameStance(item.record)
          && propositionKey(heldOf(item.record)) === key);
    }
    // A structured value keeps its predicate in its identity, so only that predicate can match.
    const narrowed = isProseStatement(payload.proposition.object) ? {} : { predicate: payload.proposition.predicate };
    return reader.holdings(payload.subjectId, { about: payload.proposition.subjectId, ...narrowed })
      .some(item => kindOf(item.record) === kind && item.record.kind === 'holding' && sameStance(item.record)
        && propositionIdentity(item.record.claim.subject, item.record.claim.predicate, objectOf(item.record.claim)) === key);
  }

  private syncCanonicalRelationships(workspaceId: string, record: NarrativeEventLedgerRecord, appliedOperationIds: Set<string>): void {
    const hasLinks = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entity_links'").get();
    if (!hasLinks) return;
    const relationshipValueOnly = record.proposal.provenance.interpreter === 'model'
      && record.proposal.evidence[0]?.originType !== 'worldbuild-update';
    for (const operation of record.proposal.changeSet.operations) {
      if (operation.type !== 'set-relationship' || !appliedOperationIds.has(operation.id)) continue;
      const relationship = operation.relationship;
      const current = this.db.prepare(`
        SELECT id, label, metadata_json AS metadataJson FROM entity_links
        WHERE workspaceId = ? AND fromId = ? AND relType = 'related_to' AND toId = ?
        ORDER BY createdAt LIMIT 1
      `).get(workspaceId, relationship.sourceEntityId, relationship.targetEntityId) as { id: string; label: string | null; metadataJson: string | null } | undefined;
      const metadata = current?.metadataJson ? JSON.parse(current.metadataJson) as Record<string, unknown> : {};
      const nextMetadata = JSON.stringify(relationshipValueOnly
        ? { ...metadata, value: relationship.value, sourceEventId: relationship.sourceEventId, updatedBy: 'ai' }
        : { ...metadata, value: relationship.value, description: relationship.description ?? '', sourceEventId: relationship.sourceEventId, updatedBy: 'ai' });
      if (current) {
        this.db.prepare('UPDATE entity_links SET label = ?, metadata_json = ? WHERE id = ?')
          .run(relationshipValueOnly ? current.label : relationship.title?.trim() || current.label, nextMetadata, current.id);
      } else {
        this.db.prepare(`
          INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, label, metadata_json, createdAt)
          VALUES (?, ?, ?, 'related_to', ?, ?, ?, ?)
        `).run(randomUUID(), workspaceId, relationship.sourceEntityId, relationship.targetEntityId, relationshipValueOnly ? null : relationship.title?.trim() || relationship.dimension, nextMetadata, Date.now());
      }
    }
  }

  private syncAwarenessCards(workspaceId: string, record: NarrativeEventLedgerRecord, appliedOperationIds: Set<string>): void {
    const eventId = record.proposal.changeSet.event.id;
    this.db.transaction(() => {
      for (const operation of record.proposal.changeSet.operations) {
        if (!appliedOperationIds.has(operation.id)) continue;
        if (operation.type === 'grant-awareness') {
          this.knowledgeCards.ensureAwareness({
            workspaceId,
            ownerId: operation.awareness.subjectId,
            targetId: operation.awareness.targetId,
            sourceType: 'narrative',
            sourceId: eventId,
          });
        } else if (operation.type === 'grant-knowledge') {
          const sourceId = operation.knowledge.entryId || operation.knowledge.id;
          this.knowledgeCards.ensureAwareness({
            workspaceId,
            ownerId: operation.knowledge.subjectId,
            targetId: operation.knowledge.proposition.subjectId,
            sourceType: 'statement',
            sourceId,
          });
          // Being told something means knowing who told you. Granted here, not as an operation,
          // so the review list stays about what the scene showed.
          for (const informantId of operation.knowledge.informantIds ?? []) {
            if (informantId === operation.knowledge.subjectId) continue;
            this.knowledgeCards.ensureAwareness({
              workspaceId,
              ownerId: operation.knowledge.subjectId,
              targetId: informantId,
              sourceType: 'statement',
              sourceId: `informant:${sourceId}:${informantId}`,
            });
          }
        } else if (operation.type === 'set-belief') {
          const sourceId = operation.belief.entryId || operation.belief.id;
          this.knowledgeCards.ensureAwareness({
            workspaceId,
            ownerId: operation.belief.subjectId,
            targetId: operation.belief.proposition.subjectId,
            sourceType: 'statement',
            sourceId,
          });
          // Whoever told it, and whoever it is thought to be held by, are known to the holder too.
          for (const otherId of [...(operation.belief.informantIds ?? []), ...(operation.belief.heldById ? [operation.belief.heldById] : [])]) {
            if (otherId === operation.belief.subjectId) continue;
            this.knowledgeCards.ensureAwareness({
              workspaceId,
              ownerId: operation.belief.subjectId,
              targetId: otherId,
              sourceType: 'statement',
              sourceId: `informant:${sourceId}:${otherId}`,
            });
          }
        } else if (operation.type === 'set-relationship') {
          this.knowledgeCards.ensureAwareness({
            workspaceId,
            ownerId: operation.relationship.sourceEntityId,
            targetId: operation.relationship.targetEntityId,
            sourceType: 'relationship',
            sourceId: operation.relationship.id,
          });
        }
      }
    })();
  }

  /**
   * Writes the approved operations into the story, then marks the journal event approved. A story
   * write that fails leaves the event proposed, so nothing is half applied.
   */
  private apply(record: NarrativeEventLedgerRecord, operationIds: string[] | null, turn: boolean, storyMinute?: number | null): { record: NarrativeEventLedgerRecord; checks: StoryChecks } {
    const workspaceId = record.proposal.projectId;
    const eventId = record.proposal.changeSet.event.id;
    return this.db.transaction(() => {
    const result = writeLedgerRecord(this.db, record, {
      ...(operationIds ? { operationIds } : {}),
      turn,
      ...(storyMinute !== undefined ? { storyMinute } : {})
    });
    const approved = this.ledger.setStatus(workspaceId, eventId, 'approved', new Date().toISOString())!;
    // Operations the story refused (an entity that cannot hold knowledge, one that is gone) sync nothing.
    const refused = new Set(result.skipped.filter(skip => REFUSED_REASONS.has(skip.reason)).map(skip => skip.operationId));
    const synced = new Set(record.proposal.changeSet.operations
      .map(operation => operation.id)
      .filter(id => (!operationIds || operationIds.includes(id)) && !refused.has(id)));
    this.syncCanonicalRelationships(workspaceId, approved, synced);
    this.syncAwarenessCards(workspaceId, approved, synced);
    return { record: approved, checks: result.checks };
    })();
  }
}

/** The relevance a writer gave, kept with the record; without one the category decides when read. */
function relevance(operation: { salience?: unknown }): { salience?: number } {
  const value = Number(operation.salience);
  return Number.isFinite(value) ? { salience: Math.max(0, Math.min(1, value)) } : {};
}

export function isValidNarrativeOperation(operation: NarrativeOperation): boolean {
  return validateNarrativeOperation(operation).success;
}

function buildOperations(
  input: CreateEventInput,
  fingerprint: string,
  relationships: RelationshipContext,
  hasAwareness: (subjectId: string, targetId: string) => boolean
): NarrativeOperation[] {
  const eventId = `evt_${fingerprint}`;
  const evidenceIds = [`evidence_${fingerprint}`];
  return input.event.operations.flatMap((operation, index): NarrativeOperation[] => {
    if (!isAllowed(operation, input.allowedEntityIds, input.excludedRelationshipSourceIds)) return [];
    const suffix = `${fingerprint}_${index}`;
    if (operation.type === 'end') return endOperation(operation, suffix, eventId, evidenceIds);
    if (operation.type === 'fact') return [{
      id: `op_${suffix}`,
      type: 'assert-fact',
      evidenceIds,
      fact: {
        id: `fact_${suffix}`,
        proposition: operation.proposition,
        ...category(operation),
        status: 'active',
        evidenceIds
      }
    }];
    if (operation.type === 'awareness') {
      // Awareness is binary and permanent: a repeat grant would add a row every scene the two share.
      if (operation.subjectId === operation.targetId || hasAwareness(operation.subjectId, operation.targetId)) return [];
      return [{
        id: `op_${suffix}`,
        type: 'grant-awareness',
        evidenceIds,
        awareness: {
          id: `awareness_${suffix}`,
          subjectId: operation.subjectId,
          targetId: operation.targetId,
          status: 'active',
          sourceEventId: eventId
        }
      }];
    }
    if (operation.type === 'knowledge') {
      const aware = input.event.operations.some(candidate => (
        candidate.type === 'awareness'
        && candidate.subjectId === operation.subjectId
        && candidate.targetId === operation.proposition.subjectId
      ));
      const supportedByDocument = input.originType === 'worldbuild-update';
      if (!applyEverything(input) && confidence(operation.confidence) < MIN_KNOWLEDGE_CONFIDENCE) return [];
      // Knowing something about oneself never needs an awareness of oneself.
      const needsAwareness = !aware
        && operation.subjectId !== operation.proposition.subjectId
        && !hasAwareness(operation.subjectId, operation.proposition.subjectId)
        && !supportedByDocument;
      if (needsAwareness && !input.event.participantIds.includes(operation.subjectId)) return [];
      const operations: NarrativeOperation[] = [
        ...(needsAwareness ? [{
          id: `op_${suffix}_awareness`,
          type: 'grant-awareness',
          evidenceIds,
          awareness: {
            id: `awareness_${suffix}`,
            subjectId: operation.subjectId,
            targetId: operation.proposition.subjectId,
            status: 'active',
            sourceEventId: eventId
          }
        } as const] : []),
        { id: `op_${suffix}`, type: 'grant-knowledge', evidenceIds, knowledge: { id: `knowledge_${suffix}`, entryId: operation.entryId ?? `entry_${suffix}`, subjectId: operation.subjectId, proposition: operation.proposition, sourceEventId: eventId, acquisition: operation.acquisition, confidence: confidence(operation.confidence), accessibility: operation.accessibility ?? 'available', status: 'active', ...category(operation), ...informants(operation, input.allowedEntityIds), ...(operation.supersedesId ? { supersedesId: operation.supersedesId } : {}), ...holdingNuance(operation, input.allowedEntityIds), ...relevance(operation) } }
      ];
      return operations.every(isValidNarrativeOperation) ? operations : [];
    }
    if (operation.type === 'belief') {
      const aware = input.event.operations.some(candidate => (
        candidate.type === 'awareness'
        && candidate.subjectId === operation.subjectId
        && candidate.targetId === operation.proposition.subjectId
      ));
      const needsAwareness = !aware
        && operation.subjectId !== operation.proposition.subjectId
        && !hasAwareness(operation.subjectId, operation.proposition.subjectId);
      if (needsAwareness && !input.event.participantIds.includes(operation.subjectId)) return [];
      const operations: NarrativeOperation[] = [
        ...(needsAwareness ? [{
          id: `op_${suffix}_awareness`,
          type: 'grant-awareness',
          evidenceIds,
          awareness: {
            id: `awareness_${suffix}`,
            subjectId: operation.subjectId,
            targetId: operation.proposition.subjectId,
            status: 'active',
            sourceEventId: eventId
          }
        } as const] : []),
        { id: `op_${suffix}`, type: 'set-belief', evidenceIds, belief: { id: `belief_${suffix}`, entryId: operation.entryId ?? `entry_${suffix}`, subjectId: operation.subjectId, proposition: operation.proposition, sourceEventId: eventId, confidence: confidence(operation.confidence), relationToCanon: 'unknown', status: 'active', ...category(operation), ...(operation.supersedesId ? { supersedesId: operation.supersedesId } : {}), ...holdingNuance(operation, input.allowedEntityIds), ...relevance(operation) } }
      ];
      return operations.every(isValidNarrativeOperation) ? operations : [];
    }
    if (operation.type === 'memory') return [{ id: `op_${suffix}`, type: 'record-memory', evidenceIds, memory: { id: `memory_${suffix}`, subjectId: operation.subjectId, eventId, summary: operation.summary.trim(), accessibility: operation.accessibility ?? 'available', status: 'active', ...category(operation), relatedEntityIds: unique(operation.relatedEntityIds ?? []).filter(id => input.allowedEntityIds.has(id)), ...(operation.occurredOn ? { occurredOn: operation.occurredOn } : {}), ...(operation.supersedesMemoryId ? { supersedesMemoryId: operation.supersedesMemoryId } : {}), ...(operation.mergesMemoryIds?.length ? { mergesMemoryIds: unique(operation.mergesMemoryIds) } : {}), ...relevance(operation) } }];
    const valueOnly = isModelAuthored(input);
    const dimension = valueOnly ? 'overall' : operation.dimension.trim().toLowerCase();
    const baseline = relationships.baseline(operation.sourceEntityId, operation.targetEntityId, dimension);
    const previousValue = baseline.value;
    const requestedValue = Math.max(-100, Math.min(100, Number(operation.value)));
    if (!Number.isFinite(requestedValue)) return [];
    const requestedImpact = operation.impact === 'drastic' || operation.impact === 'significant' ? operation.impact : 'meaningful';
    let impact: RelationshipImpact = requestedImpact;
    if (impact === 'drastic' && input.event.confidence < 0.95) impact = 'significant';
    if (impact === 'significant' && input.event.confidence < 0.9) impact = 'meaningful';
    const cause = operation.cause ? String(operation.cause) : null;
    const current = baseline.exists ? previousValue : null;
    // Bands and per-cause ceilings hold the interpreter only; an author's own entry is taken as written.
    const limited = valueOnly ? limitRelationshipChange({ current, requested: requestedValue, impact, cause }) : null;
    const note: RelationshipNote = {
      sourceEntityId: operation.sourceEntityId,
      targetEntityId: operation.targetEntityId,
      cause,
      impact,
      from: current,
      requested: requestedValue,
      applied: limited ? limited.value : requestedValue,
      table: limited?.table ?? (baseline.exists ? 'deepen' : 'initial'),
      ...(limited?.refused ? { reason: limited.refused } : {})
    };
    const day = relationships.storyDay;
    if (valueOnly && note.applied !== null && day && cause && isDailyLimited(cause, current)
      && relationships.causeUsedOn(operation.sourceEntityId, operation.targetEntityId, cause, day)) {
      note.applied = null;
      note.reason = 'daily-limit';
    }
    if (valueOnly) relationships.notes.push(note);
    if (note.applied === null) return [];
    const value = note.applied;
    const alreadyAware = hasAwareness(operation.sourceEntityId, operation.targetEntityId)
      || input.event.operations.some(candidate => (
        candidate.type === 'awareness'
        && candidate.subjectId === operation.sourceEntityId
        && candidate.targetId === operation.targetEntityId
      ));
    return [
      ...(!alreadyAware ? [{
        id: `op_${suffix}_awareness`,
        type: 'grant-awareness',
        evidenceIds,
        awareness: {
          id: `awareness_${suffix}`,
          subjectId: operation.sourceEntityId,
          targetId: operation.targetEntityId,
          status: 'active',
          sourceEventId: eventId
        }
      } as const] : []),
      {
        id: `op_${suffix}`,
        type: 'set-relationship',
        evidenceIds,
        relationship: {
          id: `relationship_${suffix}`,
          sourceEntityId: operation.sourceEntityId,
          targetEntityId: operation.targetEntityId,
          dimension,
          value,
          previousValue,
          ...(operation.cause ? { cause: operation.cause as RelationshipState['cause'] } : {}),
          ...(valueOnly && requestedValue !== value ? { requestedValue } : {}),
          ...(valueOnly && day ? { occurredOn: day } : {}),
          sourceEventId: eventId,
          ...(!valueOnly && operation.title?.trim() ? { title: operation.title.trim() } : {}),
          ...(!valueOnly && operation.description?.trim() ? { description: operation.description.trim() } : {})
        }
      }
    ];
  });
}

/** An ending is written as the record it ends, carrying the status it ends with. */
function endOperation(
  operation: Extract<ExtractedNarrativeOperation, { type: 'end' }>,
  suffix: string,
  eventId: string,
  evidenceIds: string[]
): NarrativeOperation[] {
  const id = `op_${suffix}`;
  if (operation.kind === 'memory') {
    if (operation.status !== 'forgotten') return [];
    return [{ id, type: 'record-memory', evidenceIds, memory: { id: `memory_${suffix}`, subjectId: operation.subjectId, eventId, summary: String(operation.summary ?? '').trim(), accessibility: 'available', status: 'forgotten', supersedesMemoryId: operation.recordId } }];
  }
  if (!operation.proposition) return [];
  // A record written before entries existed is its own entry.
  const target = { id: `${operation.kind}_${suffix}`, entryId: operation.entryId ?? operation.recordId };
  if (operation.kind === 'belief') {
    if (operation.status !== 'abandoned') return [];
    return [{ id, type: 'set-belief', evidenceIds, belief: { ...target, subjectId: operation.subjectId, proposition: operation.proposition, sourceEventId: eventId, confidence: 1, relationToCanon: 'unknown', status: 'abandoned' } }];
  }
  if (operation.status !== 'forgotten' && operation.status !== 'revoked') return [];
  return [{ id, type: 'grant-knowledge', evidenceIds, knowledge: { ...target, subjectId: operation.subjectId, proposition: operation.proposition, sourceEventId: eventId, acquisition: operation.acquisition ?? 'witness', confidence: 1, accessibility: 'available', status: operation.status } }];
}

function endsOrRevises(operation: NarrativeOperation): boolean {
  if (operation.type === 'record-memory') return (operation.memory.status ?? 'active') !== 'active' || Boolean(operation.memory.supersedesMemoryId);
  if (operation.type === 'grant-knowledge') return operation.knowledge.status !== 'active' || Boolean(operation.knowledge.supersedesId);
  if (operation.type === 'set-belief') return operation.belief.status !== 'active' || Boolean(operation.belief.supersedesId);
  return false;
}

/**
 * How a holding was held, told or reasoned, kept only where it means something: a teller's intent
 * and record with a teller, premises with an inference, a circle with a secret.
 */
function holdingNuance(
  operation: Extract<ExtractedNarrativeOperation, { type: 'knowledge' | 'belief' }>,
  allowed: Set<string>
): Record<string, unknown> {
  const others = (values: string[] | undefined) => unique(values ?? []).filter(id => id !== operation.subjectId && allowed.has(id));
  const tellers = operation.type === 'knowledge'
    ? (operation.acquisition === 'reported' ? others(operation.informantIds) : [])
    : others(operation.informantIds);
  const inferred = operation.type === 'knowledge' ? operation.acquisition === 'inferred' : !tellers.length;
  const premises = inferred ? unique(operation.premiseIds ?? []) : [];
  const circle = operation.type === 'knowledge' && normalizeKnowledgeCategory(operation.category) === 'secret' ? others(operation.sharedWith) : [];
  return {
    ...(operation.negated === true ? { negated: true } : {}),
    ...(tellers.length && (operation.intent === 'honest' || operation.intent === 'deceptive') ? { intent: operation.intent } : {}),
    ...(tellers.length && operation.sourceRecordId ? { sourceRecordId: operation.sourceRecordId } : {}),
    ...(premises.length ? { premiseIds: premises } : {}),
    ...(circle.length ? { sharedWith: circle } : {}),
    ...(operation.type === 'belief' && tellers.length ? { informantIds: tellers } : {}),
    ...(operation.type === 'belief' && operation.attitude === 'suspects' ? { attitude: 'suspects' } : {}),
    ...(operation.type === 'belief' && operation.heldById && operation.heldById !== operation.subjectId && allowed.has(operation.heldById) ? { heldById: operation.heldById } : {})
  };
}

/** Only hearsay has a teller, and a subject is never its own; the model is not trusted on either. */
function informants(
  operation: Extract<ExtractedNarrativeOperation, { type: 'knowledge' }>,
  allowed: Set<string>
): { informantIds?: string[] } {
  if (operation.acquisition !== 'reported') return {};
  const ids = unique(operation.informantIds ?? [])
    .filter(id => id !== operation.subjectId && allowed.has(id));
  return ids.length ? { informantIds: ids } : {};
}

/**
 * One event moves a given bar once. Two adjustments for the same pair would race: only the last
 * survives in the projection while both stay in the store.
 */
function deduplicateOperations(operations: NarrativeOperation[]): NarrativeOperation[] {
  const awarenessPairs = new Set<string>();
  const relationshipPairs = new Set<string>();
  const holdings = new Set<string>();
  return operations.filter(operation => {
    if (operation.type === 'grant-knowledge' || operation.type === 'set-belief') {
      // The same holder told the same thing twice in one event is one holding.
      const held = operation.type === 'grant-knowledge' ? operation.knowledge : operation.belief;
      const { subjectId, predicate, object } = held.proposition as { subjectId: string; predicate: string; object: unknown };
      const key = JSON.stringify([operation.type, held.subjectId, subjectId, predicate, object]);
      if (holdings.has(key)) return false;
      holdings.add(key);
      return true;
    }
    if (operation.type === 'set-relationship') {
      const pair = `${operation.relationship.sourceEntityId}\u0000${operation.relationship.targetEntityId}\u0000${operation.relationship.dimension}`;
      if (relationshipPairs.has(pair)) return false;
      relationshipPairs.add(pair);
      return true;
    }
    if (operation.type !== 'grant-awareness') return true;
    const pair = `${operation.awareness.subjectId}\u0000${operation.awareness.targetId}`;
    if (awarenessPairs.has(pair)) return false;
    awarenessPairs.add(pair);
    return true;
  });
}

function isAllowed(operation: ExtractedNarrativeOperation, allowed: Set<string>, excludedRelationshipSourceIds = new Set<string>()): boolean {
  if (operation.type === 'relationship') {
    return typeof operation.sourceEntityId === 'string'
      && typeof operation.targetEntityId === 'string'
      && !excludedRelationshipSourceIds.has(operation.sourceEntityId)
      && allowed.has(operation.sourceEntityId)
      && allowed.has(operation.targetEntityId)
      && typeof operation.dimension === 'string'
      && Boolean(operation.dimension.trim());
  }
  if (operation.type === 'fact') return allowed.has(operation.proposition.subjectId) && Boolean(operation.proposition.predicate.trim());
  if (!allowed.has(operation.subjectId)) return false;
  if (operation.type === 'awareness') return allowed.has(operation.targetId);
  if (operation.type === 'belief' && operation.heldById && !allowed.has(operation.heldById)) return false;
  if (operation.type === 'knowledge' || operation.type === 'belief') return allowed.has(operation.proposition.subjectId) && Boolean(operation.proposition.predicate.trim());
  if (operation.type === 'memory') return operation.salience >= MIN_MEMORY_SALIENCE && Boolean(operation.summary.trim());
  return true;
}

/**
 * What changes what characters may say or do waits for a person. Confident world lore does not:
 * queueing it only trains the reviewer to approve without reading.
 */
const REVIEWED_KNOWLEDGE_CATEGORIES = new Set(['secret', 'identity']);
const REVIEWED_RELATIONSHIP_CAUSES = new Set(['betrayal', 'sacrifice', 'cruelty', 'humiliation', 'forgiveness', 'rejection']);

function requiresReview(event: ExtractedNarrativeEvent): boolean {
  if (event.confidence < AUTO_CONFIDENCE) return true;
  return event.operations.some(operation => {
    // Correcting or ending what a person wrote is theirs to accept.
    if ('authored' in operation && operation.authored) return true;
    if (operation.type === 'end') return false;
    if (operation.type === 'belief') return true;
    if (operation.type === 'relationship') {
      return operation.impact === 'drastic' || REVIEWED_RELATIONSHIP_CAUSES.has(String(operation.cause));
    }
    // A memory waits for nobody: one that matters little fades on its own, and any can be brought back.
    if (operation.type === 'memory') return false;
    if (operation.type === 'knowledge' && REVIEWED_KNOWLEDGE_CATEGORIES.has(String(operation.category))) return true;
    // A lie is the narrator's to see; recording one changes what the hearer will act on.
    if (operation.type === 'knowledge' && operation.intent === 'deceptive') return true;
    return operation.confidence < AUTO_CONFIDENCE;
  });
}

function storyJob(row: Record<string, unknown>): NarrativeStoryJob {
  return {
    workspaceId: String(row.workspace_id),
    originId: String(row.origin_id),
    status: String(row.status) as NarrativeStoryJob['status'],
    handoff: parseJson(String(row.handoff_json ?? '{}')) ?? {},
    error: row.error_message ? String(row.error_message) : null,
    attempts: Number(row.attempts) || 0
  };
}

function hasChecks(checks: StoryChecks): boolean {
  return checks.breaches.length + checks.unsupported.length > 0;
}

function fingerprintEvent(workspaceId: string, originId: string, event: ExtractedNarrativeEvent): string {
  return createHash('sha256').update(JSON.stringify({ workspaceId, originId, type: event.type, description: event.description.trim().toLowerCase(), operations: event.operations })).digest('hex').slice(0, 24);
}

/** Refusals are only reported when there were any, so a clean turn stays a clean result. */
function rejected(review: QualityReview): Pick<CreateEventResult, 'rejections'> {
  return review.rejections.length ? { rejections: review.rejections } : {};
}

/** Only the interpreter is held to the taxonomy; a Worldbuild update or an author's entry is deliberate. */
function isModelAuthored(input: CreateEventInput): boolean {
  return (input.provenanceInterpreter ?? 'model') === 'model' && input.originType !== 'worldbuild-update';
}

function applyEverything(input: CreateEventInput): boolean {
  return input.autoApplyAll === true
    && (input.provenanceInterpreter ?? 'model') === 'model';
}

/** The gate already narrowed the value to the closed vocabulary; the cast only tells the compiler. */
function category<T extends string>(operation: ExtractedNarrativeOperation): { category?: T } {
  return 'category' in operation && operation.category ? { category: operation.category as T } : {};
}

function propositionKey(proposition: Proposition): string {
  return propositionIdentity(proposition.subjectId, proposition.predicate, proposition.object);
}

/** What a second-order record says the other holder holds, as the writer kept it. */
function heldOf(record: Parameters<typeof metadataOf>[0]): Proposition {
  const held = metadataOf(record).held as Partial<Proposition> | undefined;
  return { subjectId: String(held?.subjectId ?? ''), predicate: String(held?.predicate ?? ''), object: held?.object ?? null };
}

function unique(values: string[]): string[] { return [...new Set(values.filter(Boolean))]; }
function confidence(value: number): number { return Math.max(0, Math.min(1, Number(value))); }
function normalizeText(value: string): string { return value.trim().toLocaleLowerCase().replace(/\s+/g, ' '); }
function parseJson(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
