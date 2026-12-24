import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { normalizeLocationSize, type LocationSize } from '../../../shared/location-sizes';
import { loadLocationChain, proposeLocationParent } from '../worldbuild/location-graph';
import { defaultRaceFor, withFieldDefaults } from '../worldbuild/field-defaults';
import { applyStartingProfile, resolveStartingProfile, type StartingProfile } from './starting-profile';
import { RoleplaySystem } from './roleplay-system';
import { beginReplacement, cancelReplacement, completeReplacement } from './umwelt/story-lifecycle';
import { retireStoryEntity } from './umwelt/story-entities';
import { creationKindOf, DEFAULT_ENTITY_CREATION_POLICY, type EntityCreationPolicy } from '../../../shared/entity-creation-policy';
const { entitiesNamedInPart } = require('../world-index/name-parts');


export type NarrativeEntityType = 'Characters' | 'Creatures' | 'Locations' | 'Items' | 'Races' | 'Factions';
export type NarrativeEntityDecision = 'new' | 'ambiguous' | 'conflicting';

export interface NarrativeEntityProposal {
  referenceId: string;
  name: string;
  type: NarrativeEntityType;
  aliases?: string[];
  description: string;
  excerpt: string;
  confidence: number;
  decision: NarrativeEntityDecision;
  identityEstablished: boolean;
  reason?: string;
  itemNature?: 'unique' | 'type';
  /** A Creature is one being or a whole species. */
  scope?: 'individual' | 'group';
  /** The race or species a new character or creature belongs to, by its existing id. */
  groupId?: string;
  /** The existing thing a new one was made from, copied from or split off. */
  derivedFromId?: string;
  /** The interpreter was unsure whether this is one thing or a kind; it waits for the user whatever the policy. */
  classificationDoubt?: boolean;
  scenePresence?: 'participant' | 'observer' | 'nearby' | 'absent';
  size?: LocationSize;
  /** Suggested container for a new Location; the link is written only when the proposal is approved. */
  insideId?: string;
  /** Where a new character starts, already checked against the world's rules. */
  startingProfile?: StartingProfile;
}

export interface NarrativeEntityContext {
  sceneLocationId?: string | null;
  policy?: EntityCreationPolicy;
  autoApplyAll?: boolean;
}

/** What the user chose when the interpreter was unsure: one being or a species, a named or an ordinary item. */
export interface NarrativeEntityClassification {
  scope?: 'individual' | 'group';
  itemNature?: 'unique' | 'type';
}

export interface NarrativeEntityIdentityUpdate {
  referenceId: string;
  entityId: string;
  canonicalName?: string;
  aliases?: string[];
  excerpt: string;
  confidence: number;
  identityEstablished: boolean;
  reason?: string;
}

interface StoredNarrativeEntityIdentityUpdate extends NarrativeEntityIdentityUpdate {
  previousCanonicalName: string;
  previousAliases: string[];
  /** The existing entity the renamed one turned out to be; approving merges the two. */
  mergeIntoId?: string;
}

export interface NarrativeEntityChange {
  id: string;
  entityId: string | null;
  createdEntity: boolean;
  proposal: NarrativeEntityProposal;
  identityUpdate?: StoredNarrativeEntityIdentityUpdate;
  status: 'pending' | 'applied' | 'rejected' | 'conflicting';
  provenanceId: string;
  createdAt: number;
  resolvedAt: number | null;
}

interface EntityRow {
  id: string;
  type: string;
  canonicalName: string;
  aliases: string;
  data?: string;
  status?: string;
}

const AUTO_TYPES = new Set<NarrativeEntityType>(['Characters', 'Creatures']);
const SCENE_LOCATION_SIZES = new Set(['spot', 'place']);
const OPEN_CHANGE_TABLES = ['roleplay_resource_changes', 'roleplay_progress_changes', 'roleplay_skill_changes', 'roleplay_condition_changes', 'roleplay_scene_changes', 'roleplay_inventory_changes', 'roleplay_entity_changes'];

type TurnSnapshot = Record<string, Array<Record<string, unknown>> | undefined>;

/**
 * Entity columns in each snapshot section. A snapshot can predate a merge or a delete, so its ids
 * are redirected to the surviving entity, and rows naming a missing one are not restored.
 */
export const SNAPSHOT_ENTITY_COLUMNS: Record<string, { table: string; required?: string[]; nullable?: string[]; lists?: string[] }> = {
  settings: { table: 'roleplay_workspace_settings', nullable: ['player_entity_id', 'location_entity_id'] },
  scenes: { table: 'narrative_scenes', nullable: ['location_id', 'focal_subject_id'], lists: ['allowed_subject_ids_json'] },
  participants: { table: 'narrative_scene_participants', required: ['entity_id'] },
  observers: { table: 'narrative_scene_possible_observers', required: ['entity_id'] },
  objects: { table: 'roleplay_scene_objects', required: ['entity_id'] },
  nearby: { table: 'roleplay_scene_nearby', required: ['entity_id'] },
  equipment: { table: 'roleplay_equipment', required: ['entity_id', 'item_id'] },
  locationInventory: { table: 'roleplay_location_inventory', required: ['location_id', 'item_id'] },
  resources: { table: 'roleplay_resource_values', required: ['target_id'] },
  progress: { table: 'roleplay_progress_values', required: ['target_id'] },
  skills: { table: 'roleplay_skill_values', required: ['entity_id'] },
  conditions: { table: 'roleplay_conditions', required: ['entity_id'] },
  links: { table: 'entity_links', required: ['fromId', 'toId'] }
};

interface TurnRestorePoint {
  snapshot: TurnSnapshot;
  lifecycle: Array<{ originId: string; row: { status: string; replacement_origin_id: string | null; updated_at: number } | null }>;
  changes: Array<{ table: string; change_id: string; status: string; resolved_at: number | null }>;
  entities: Array<{ id: string; status: string }>;
  manifests: Array<{ request_id: string; status: string; updated_at: number }>;
}
const AUTO_CONFIDENCE = 0.9;

export class NarrativeEntitySystem {
  constructor(private readonly db: Database.Database) {}

  private creationMode(policy: EntityCreationPolicy, subject: NarrativeEntityProposal): 'off' | 'review' | 'auto' {
    const kind = creationKindOf(subject);
    return kind ? policy[kind] : 'review';
  }

  resolveOrPropose(
    workspaceId: string,
    provenanceId: string,
    input: NarrativeEntityProposal,
    context: NarrativeEntityContext = {}
  ): NarrativeEntityChange {
    const normalized = normalizeProposal(input);
    const changeId = `${provenanceId}:entity:${normalized.referenceId}`;
    const previous = this.getChange(workspaceId, changeId);
    if (previous) return previous;
    const individual = AUTO_TYPES.has(normalized.type) && normalized.scope !== 'group';
    const startingProfile = individual ? resolveStartingProfile(this.db, workspaceId, input.startingProfile) : undefined;
    const proposal = this.withKnownReferences(workspaceId, this.withSuggestedContainer(workspaceId, startingProfile ? { ...normalized, startingProfile } : normalized, context.sceneLocationId));
    const policy = context.policy ?? DEFAULT_ENTITY_CREATION_POLICY;
    const applyAll = context.autoApplyAll === true;
    let effectiveProposal = proposal;
    let mode = this.creationMode(policy, proposal);
    // Apply Everything keeps the caller's reading when it is enabled. If that reading is off,
    // the alternate reading is used only when it is enabled too.
    if (proposal.classificationDoubt && mode === 'off') {
      const alternate = otherReading(proposal);
      const alternateMode = this.creationMode(policy, alternate);
      if (alternateMode !== 'off') {
        if (applyAll) {
          effectiveProposal = { ...alternate, classificationDoubt: false };
          mode = alternateMode;
        } else {
          mode = 'review';
        }
      }
    }
    const match = effectiveProposal.identityEstablished
      ? this.findExactMatch(workspaceId, effectiveProposal)
      : undefined;
    if (match) return this.saveChange(workspaceId, changeId, match.id, false, effectiveProposal, 'applied', provenanceId);
    if (mode === 'off') {
      return this.saveChange(workspaceId, changeId, null, false, { ...effectiveProposal, reason: 'The AI does not create this kind of thing in this workspace.' }, 'rejected', provenanceId);
    }
    // Linking on a guess would mix the facts of two people unseen, so a name that may be someone
    // already known goes to the user instead.
    const known = effectiveProposal.identityEstablished ? this.mayAlreadyExist(workspaceId, effectiveProposal) : [];
    if (known.length) {
      const names = known.slice(0, 3).map(row => row.canonicalName).join(', ');
      const reason = `"${proposal.name}" may be ${names}, already in the world.`;
      return this.saveChange(workspaceId, changeId, null, false, { ...effectiveProposal, decision: 'ambiguous', reason }, 'pending', provenanceId);
    }
    const established = effectiveProposal.decision === 'new' && effectiveProposal.identityEstablished;
    // A room or a scene's place is only created inside somewhere the world already has.
    const homeless = effectiveProposal.type === 'Locations' && SCENE_LOCATION_SIZES.has(effectiveProposal.size ?? 'place')
      && (!effectiveProposal.insideId || (applyAll && !this.confirmedLocationContainer(workspaceId, effectiveProposal.insideId)));
    const canApply = (mode === 'auto' || applyAll)
      && established
      && (applyAll || effectiveProposal.confidence >= AUTO_CONFIDENCE)
      && (applyAll || !effectiveProposal.classificationDoubt)
      && !homeless;

    if (canApply) {
      const revived = this.findRevivable(workspaceId, effectiveProposal);
      const entityId = revived?.id ?? randomUUID();
      if (revived) this.revive(workspaceId, revived.id);
      else this.createEntity(workspaceId, entityId, effectiveProposal, provenanceId, 'confirmed');
      return this.saveChange(workspaceId, changeId, entityId, true, effectiveProposal, 'applied', provenanceId);
    }
    if (established) {
      // Provisional: the story can name it from this turn on; approval confirms it, rejection removes it.
      const entityId = randomUUID();
      this.createEntity(workspaceId, entityId, effectiveProposal, provenanceId, 'proposed');
      return this.saveChange(workspaceId, changeId, entityId, true, effectiveProposal, 'pending', provenanceId);
    }
    const status = effectiveProposal.decision === 'conflicting' ? 'conflicting' : 'pending';
    return this.saveChange(workspaceId, changeId, null, false, effectiveProposal, status, provenanceId);
  }

  resolveIdentityUpdate(
    workspaceId: string,
    provenanceId: string,
    input: NarrativeEntityIdentityUpdate,
    updatePolicy: 'manual' | 'review' | 'automatic',
    autoApplyAll = false
  ): NarrativeEntityChange | undefined {
    if (updatePolicy === 'manual' && !autoApplyAll) return undefined;
    const update = normalizeIdentityUpdate(input);
    const changeId = `${provenanceId}:entity-identity:${update.referenceId}`;
    const previous = this.getChange(workspaceId, changeId);
    if (previous) return previous;

    const entity = this.getIdentityTarget(workspaceId, update.entityId);
    if (!entity || !AUTO_TYPES.has(entity.type as NarrativeEntityType)) return undefined;
    if (entity.type === 'Creatures' && parseObject(entity.data).scope === 'group') return undefined;
    if (!update.identityEstablished) return undefined;

    const desiredCanonicalName = String(update.canonicalName ?? '').trim();
    const canonicalChanged = Boolean(desiredCanonicalName)
      && normalizeIdentity(desiredCanonicalName) !== normalizeIdentity(entity.canonicalName);
    const existingAliases = parseAliases(entity.aliases);
    const aliases = uniqueIdentityValues(update.aliases ?? [])
      .filter(alias => normalizeIdentity(alias) !== normalizeIdentity(desiredCanonicalName || entity.canonicalName))
      .filter(alias => ![entity.canonicalName, ...existingAliases].some(existing => normalizeIdentity(existing) === normalizeIdentity(alias)));
    if (!canonicalChanged && !aliases.length) return undefined;

    const requestedNames = [canonicalChanged ? desiredCanonicalName : '', ...aliases].filter(Boolean);
    const conflict = this.findIdentityCollision(workspaceId, entity.id, requestedNames);
    // A rename onto a name the world already has would leave two sheets for one being; approval merges them.
    const mergeInto = conflict && canonicalChanged && conflict.type === entity.type
      && [conflict.canonicalName, ...parseAliases(conflict.aliases)].some(name => normalizeIdentity(name) === normalizeIdentity(desiredCanonicalName))
      ? conflict
      : undefined;
    if (!autoApplyAll && updatePolicy === 'automatic' && conflict && !mergeInto) return undefined;
    const storedUpdate: StoredNarrativeEntityIdentityUpdate = {
      ...update,
      ...(canonicalChanged ? { canonicalName: desiredCanonicalName } : {}),
      aliases,
      previousCanonicalName: entity.canonicalName,
      previousAliases: existingAliases,
      ...(mergeInto
        ? { mergeIntoId: mergeInto.id, reason: update.reason || `${entity.canonicalName} is ${mergeInto.canonicalName}; approving merges the two sheets.` }
        : conflict ? { reason: update.reason || `Identity overlaps with ${conflict.canonicalName}.` } : {})
    };
    const proposal = identityUpdateProposal(entity, storedUpdate, Boolean(conflict && !mergeInto));
    const canApply = (updatePolicy === 'automatic' || autoApplyAll)
      && (autoApplyAll || update.confidence >= AUTO_CONFIDENCE)
      && !conflict;
    if (canApply) this.applyIdentityUpdate(workspaceId, storedUpdate);
    return this.saveChange(
      workspaceId,
      changeId,
      entity.id,
      false,
      proposal,
      canApply ? 'applied' : conflict && !mergeInto ? 'conflicting' : 'pending',
      provenanceId,
      storedUpdate
    );
  }

  listChanges(workspaceId: string): NarrativeEntityChange[] {
    return (this.db.prepare(`
      SELECT changes.* FROM roleplay_entity_changes changes
      LEFT JOIN narrative_origin_lifecycle lifecycle
        ON lifecycle.workspace_id = changes.workspace_id AND lifecycle.origin_id = changes.provenance_id
      WHERE changes.workspace_id = ? AND COALESCE(lifecycle.status, 'active') = 'active'
      ORDER BY changes.created_at, changes.change_id
    `).all(workspaceId) as Array<Record<string, unknown>>).map(hydrateChange);
  }

  /**
   * The level, attributes and skills a sheet this turn created was given. A confirmed sheet takes
   * them now; a provisional one keeps them on its change until it is approved.
   */
  setStartingProfile(workspaceId: string, changeId: string, input: unknown): StartingProfile | undefined {
    const change = this.getChange(workspaceId, changeId);
    const { proposal } = change ?? {};
    if (!change?.entityId || !change.createdEntity || !proposal) return undefined;
    if (proposal.type !== 'Characters' && !(proposal.type === 'Creatures' && proposal.scope !== 'group')) return undefined;
    const profile = resolveStartingProfile(this.db, workspaceId, input);
    if (!profile) return undefined;
    const row = this.db.prepare('SELECT status FROM entities WHERE workspaceId = ? AND id = ?')
      .get(workspaceId, change.entityId) as { status: string } | undefined;
    if (!row) return undefined;
    if (row.status === 'proposed') this.saveProposal(workspaceId, changeId, { ...proposal, startingProfile: profile });
    else applyStartingProfile(this.db, workspaceId, change.entityId, profile, change.provenanceId);
    return profile;
  }

  resolveChange(workspaceId: string, changeId: string, decision: 'approved' | 'rejected', classification: NarrativeEntityClassification = {}): NarrativeEntityChange {
    const change = this.getChange(workspaceId, changeId);
    if (!change) throw new Error('Narrative entity change was not found.');
    if (change.status === 'applied' || change.status === 'rejected') return change;
    const provisional = this.provisionalEntity(workspaceId, change);

    if (decision === 'rejected') {
      if (provisional) this.removeProvisional(workspaceId, provisional);
      this.updateStatus(workspaceId, changeId, 'rejected', null, Boolean(provisional));
      return this.getChange(workspaceId, changeId)!;
    }

    if (provisional) {
      const proposal = classified(change.proposal, classification);
      this.db.prepare("UPDATE entities SET status = 'confirmed', data = ?, last_modified = ? WHERE workspaceId = ? AND id = ?")
        .run(JSON.stringify({ ...parseObject(this.entityData(workspaceId, provisional)), ...natureData(proposal) }), Date.now(), workspaceId, provisional);
      if (proposal !== change.proposal) this.saveProposal(workspaceId, changeId, proposal);
      if (proposal.type === 'Characters' || (proposal.type === 'Creatures' && proposal.scope !== 'group')) {
        applyStartingProfile(this.db, workspaceId, provisional, proposal.startingProfile, change.provenanceId);
      }
      this.updateStatus(workspaceId, changeId, 'applied', provisional, true);
      return this.getChange(workspaceId, changeId)!;
    }

    if (change.identityUpdate?.mergeIntoId) {
      // The merge belongs to the entity store, which runs it before the approval lands here.
      if (this.getIdentityTarget(workspaceId, change.identityUpdate.entityId)) throw new Error('Merge the two sheets before approving.');
      this.updateStatus(workspaceId, changeId, 'applied', change.identityUpdate.mergeIntoId);
      return this.getChange(workspaceId, changeId)!;
    }
    if (change.identityUpdate) {
      this.applyIdentityUpdate(workspaceId, change.identityUpdate);
      this.updateStatus(workspaceId, changeId, 'applied', change.identityUpdate.entityId);
      return this.getChange(workspaceId, changeId)!;
    }

    const proposal = classified(change.proposal, classification);
    const match = this.findExactMatch(workspaceId, proposal);
    const revived = match ? undefined : this.findRevivable(workspaceId, proposal);
    const entityId = match?.id ?? revived?.id ?? randomUUID();
    if (revived) this.revive(workspaceId, revived.id);
    else if (!match) this.createEntity(workspaceId, entityId, proposal, change.provenanceId, 'confirmed');
    this.updateStatus(workspaceId, changeId, 'applied', entityId, !match);
    return this.getChange(workspaceId, changeId)!;
  }

  applyEverythingChange(
    workspaceId: string,
    changeId: string,
    mergeEntity: (sourceId: string, targetId: string) => unknown
  ): { change: NarrativeEntityChange; merge?: { sourceId: string; targetId: string } } {
    const change = this.getChange(workspaceId, changeId);
    if (!change) throw new Error('Narrative entity change was not found.');
    if (change.status === 'applied' || change.status === 'rejected') return { change };

    if (change.identityUpdate) {
      const update = change.identityUpdate;
      const source = this.getIdentityTarget(workspaceId, update.entityId);
      const target = update.mergeIntoId ? this.getIdentityTarget(workspaceId, update.mergeIntoId) : undefined;
      if (!source || (update.mergeIntoId && !target)) {
        return { change: this.resolveChange(workspaceId, changeId, 'rejected') };
      }
      if (change.status === 'conflicting' && !update.mergeIntoId) {
        return { change: this.resolveChange(workspaceId, changeId, 'rejected') };
      }
      let merge: { sourceId: string; targetId: string } | undefined;
      if (update.mergeIntoId && target) {
        mergeEntity(source.id, target.id);
        merge = { sourceId: source.id, targetId: target.id };
      }
      return { change: this.resolveChange(workspaceId, changeId, 'approved'), ...(merge ? { merge } : {}) };
    }

    let proposal = change.proposal;
    const settings = new RoleplaySystem(this.db).getSettings(workspaceId);
    if (proposal.classificationDoubt && this.creationMode(settings.entityCreation, proposal) === 'off') {
      const alternate = otherReading(proposal);
      if (this.creationMode(settings.entityCreation, alternate) !== 'off') {
        proposal = { ...alternate, classificationDoubt: false };
        this.saveProposal(workspaceId, changeId, proposal);
      }
    }
    if (!proposal.identityEstablished) {
      return { change: this.resolveChange(workspaceId, changeId, 'rejected') };
    }

    const confirmed = this.exactMatches(workspaceId, proposal, true);
    const exact = confirmed.length ? confirmed : this.exactMatches(workspaceId, proposal, false);
    const provisional = this.provisionalEntity(workspaceId, change);
    const allCandidates = exact.length ? exact : this.mayAlreadyExist(workspaceId, proposal);
    const otherCandidates = provisional
      ? allCandidates.filter(candidate => candidate.id !== provisional)
      : allCandidates;
    const candidates = otherCandidates.length ? otherCandidates : allCandidates;
    if (candidates.length > 1) {
      return { change: this.resolveChange(workspaceId, changeId, 'rejected') };
    }

    if (candidates.length === 1) {
      const target = candidates[0];
      let merge: { sourceId: string; targetId: string } | undefined;
      if (provisional && provisional !== target.id) {
        mergeEntity(provisional, target.id);
        merge = { sourceId: provisional, targetId: target.id };
        this.revive(workspaceId, target.id);
        if (proposal.startingProfile) {
          applyStartingProfile(this.db, workspaceId, target.id, proposal.startingProfile, change.provenanceId);
        }
      } else if (provisional === target.id) {
        return { change: this.resolveChange(workspaceId, changeId, 'approved') };
      } else {
        this.revive(workspaceId, target.id);
      }
      const created = change.createdEntity && change.entityId === target.id;
      this.updateStatus(workspaceId, changeId, 'applied', target.id, created);
      return { change: this.getChange(workspaceId, changeId)!, ...(merge ? { merge } : {}) };
    }

    const homeless = proposal.type === 'Locations'
      && SCENE_LOCATION_SIZES.has(proposal.size ?? 'place')
      && (!proposal.insideId || !this.confirmedLocationContainer(workspaceId, proposal.insideId));
    if (this.creationMode(settings.entityCreation, proposal) === 'off' || proposal.decision !== 'new' || homeless) {
      return { change: this.resolveChange(workspaceId, changeId, 'rejected') };
    }
    if (this.revivableMatches(workspaceId, proposal).length > 1) {
      return { change: this.resolveChange(workspaceId, changeId, 'rejected') };
    }
    return { change: this.resolveChange(workspaceId, changeId, 'approved') };
  }

  markOrigin(workspaceId: string, originId: string, status: 'active' | 'superseded' | 'deleted', replacementOriginId?: string): void {
    this.db.prepare(`
      INSERT INTO narrative_origin_lifecycle
        (workspace_id, origin_id, status, replacement_origin_id, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, origin_id) DO UPDATE SET
        status = excluded.status,
        replacement_origin_id = excluded.replacement_origin_id,
        updated_at = excluded.updated_at
    `).run(workspaceId, originId, status, replacementOriginId ?? null, Date.now());
    const entityStatus = status === 'active' ? 'confirmed' : 'proposed';
    // An entity a later turn brought back stays while that turn is active.
    this.db.prepare(`
      UPDATE entities SET status = ?, last_modified = ?
      WHERE workspaceId = ? AND id IN (
        SELECT entity_id FROM roleplay_entity_changes
        WHERE workspace_id = ? AND provenance_id = ? AND entity_id IS NOT NULL AND created_entity = 1
          AND (? = 'proposed' OR status = 'applied')
      ) AND (? = 'confirmed' OR id NOT IN (
        SELECT changes.entity_id FROM roleplay_entity_changes changes
        LEFT JOIN narrative_origin_lifecycle lifecycle
          ON lifecycle.workspace_id = changes.workspace_id AND lifecycle.origin_id = changes.provenance_id
        WHERE changes.workspace_id = ? AND changes.provenance_id != ? AND changes.created_entity = 1
          AND changes.entity_id IS NOT NULL AND COALESCE(lifecycle.status, 'active') = 'active'
      ))
    `).run(entityStatus, Date.now(), workspaceId, workspaceId, originId, entityStatus, entityStatus, workspaceId, originId);
    this.syncCreatedSkills(workspaceId, originId, status === 'active');
    if (status !== 'active') {
      for (const table of ['roleplay_resource_changes', 'roleplay_progress_changes', 'roleplay_skill_changes', 'roleplay_condition_changes', 'roleplay_scene_changes', 'roleplay_inventory_changes']) {
        if (!this.hasTable(table)) continue;
        this.db.prepare(`UPDATE ${table} SET status = 'rejected', resolved_at = ? WHERE workspace_id = ? AND provenance_id = ? AND status = 'pending'`)
          .run(Date.now(), workspaceId, originId);
      }
      this.db.prepare(`
        UPDATE roleplay_entity_changes SET status = 'rejected', resolved_at = ?
        WHERE workspace_id = ? AND provenance_id = ? AND status IN ('pending', 'conflicting')
      `).run(Date.now(), workspaceId, originId);
    }
  }

  captureTurnSnapshot(workspaceId: string, originId: string): void {
    const existing = this.db.prepare('SELECT 1 FROM roleplay_turn_snapshots WHERE workspace_id = ? AND origin_id = ?').get(workspaceId, originId);
    if (existing) return;
    this.db.prepare(`
      INSERT INTO roleplay_turn_snapshots (workspace_id, origin_id, snapshot_json, created_at)
      VALUES (?, ?, ?, ?)
    `).run(workspaceId, originId, JSON.stringify(this.buildSnapshot(workspaceId)), Date.now());
  }

  invalidateOrigin(workspaceId: string, originId: string, status: 'superseded' | 'deleted'): { restored: boolean } {
    // A turn already superseded by a replacement has had its state reverted; deleting its
    // message afterwards only records the final status.
    const current = this.originStatus(workspaceId, originId);
    if (current && current !== 'active') {
      if (status === 'deleted' && current !== 'deleted') this.markOrigin(workspaceId, originId, 'deleted');
      return { restored: false };
    }
    const hasSnapshot = Boolean(this.db.prepare(`
      SELECT 1 FROM roleplay_turn_snapshots WHERE workspace_id = ? AND origin_id = ?
    `).get(workspaceId, originId));
    // The latest turn is the last one that touched the state, whether its analysis finished or failed.
    const latest = this.db.prepare(`
      SELECT origin_id FROM roleplay_turn_snapshots
      WHERE workspace_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM narrative_origin_lifecycle lifecycle
          WHERE lifecycle.workspace_id = roleplay_turn_snapshots.workspace_id
            AND lifecycle.origin_id = roleplay_turn_snapshots.origin_id
            AND lifecycle.status != 'active'
        )
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `).get(workspaceId) as { origin_id: string } | undefined;
    if (hasSnapshot && latest && latest.origin_id !== originId) {
      throw new Error('A narrative turn can only be removed after its later turns have been reverted.');
    }
    const restored = latest?.origin_id === originId && this.restoreTurnSnapshot(workspaceId, originId);
    this.markOrigin(workspaceId, originId, status);
    if (this.hasTable('narrative_context_manifests')) {
      this.db.prepare(`
        UPDATE narrative_context_manifests
        SET status = 'invalidated', updated_at = ?
        WHERE workspace_id = ? AND origin_id = ?
      `).run(Date.now(), workspaceId, originId);
    }
    return { restored };
  }

  /** The new reply is written against the state before the replaced turns; the restore point undoes this if it is never saved. */
  beginTurnReplacement(workspaceId: string, originIds: string[]): string | null {
    const origins = [...new Set(originIds.filter(Boolean))];
    if (!origins.length) return null;
    const replacementId = randomUUID();
    this.db.transaction(() => {
      const restore: TurnRestorePoint = {
        snapshot: this.buildSnapshot(workspaceId),
        lifecycle: origins.map(originId => ({
          originId,
          row: (this.db.prepare(`
            SELECT status, replacement_origin_id, updated_at FROM narrative_origin_lifecycle
            WHERE workspace_id = ? AND origin_id = ?
          `).get(workspaceId, originId) as TurnRestorePoint['lifecycle'][number]['row']) ?? null
        })),
        changes: this.openChanges(workspaceId, origins),
        entities: this.createdEntityStatuses(workspaceId, origins),
        manifests: this.hasTable('narrative_context_manifests')
          ? this.db.prepare(`
              SELECT request_id, status, updated_at FROM narrative_context_manifests
              WHERE workspace_id = ? AND origin_id IN (${origins.map(() => '?').join(', ')})
            `).all(workspaceId, ...origins) as TurnRestorePoint['manifests']
          : []
      };
      this.db.prepare(`
        INSERT INTO narrative_turn_replacements (workspace_id, replacement_id, origin_ids_json, restore_json, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(workspaceId, replacementId, JSON.stringify(origins), JSON.stringify(restore), Date.now());
      for (const originId of origins) this.invalidateOrigin(workspaceId, originId, 'superseded');
    })();
    beginReplacement(this.db, workspaceId, replacementId, origins);
    return replacementId;
  }

  completeTurnReplacement(workspaceId: string, replacementId: string): void {
    const row = this.db.prepare('SELECT origin_ids_json FROM narrative_turn_replacements WHERE workspace_id = ? AND replacement_id = ?')
      .get(workspaceId, replacementId) as { origin_ids_json: string } | undefined;
    this.db.prepare('DELETE FROM narrative_turn_replacements WHERE workspace_id = ? AND replacement_id = ?')
      .run(workspaceId, replacementId);
    if (row) completeReplacement(this.db, workspaceId, replacementId, parseOrigins(row.origin_ids_json));
  }

  cancelTurnReplacement(workspaceId: string, replacementId: string): boolean {
    const row = this.db.prepare(`
      SELECT restore_json FROM narrative_turn_replacements WHERE workspace_id = ? AND replacement_id = ?
    `).get(workspaceId, replacementId) as { restore_json: string } | undefined;
    if (!row) return false;
    const restore = JSON.parse(row.restore_json) as TurnRestorePoint;
    this.db.transaction(() => {
      this.applySnapshot(workspaceId, restore.snapshot);
      for (const { originId, row: lifecycle } of restore.lifecycle) {
        if (!lifecycle) {
          this.db.prepare('DELETE FROM narrative_origin_lifecycle WHERE workspace_id = ? AND origin_id = ?')
            .run(workspaceId, originId);
          continue;
        }
        this.db.prepare(`
          INSERT INTO narrative_origin_lifecycle (workspace_id, origin_id, status, replacement_origin_id, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(workspace_id, origin_id) DO UPDATE SET
            status = excluded.status, replacement_origin_id = excluded.replacement_origin_id, updated_at = excluded.updated_at
        `).run(workspaceId, originId, lifecycle.status, lifecycle.replacement_origin_id, lifecycle.updated_at);
      }
      for (const { originId, row: lifecycle } of restore.lifecycle) this.syncCreatedSkills(workspaceId, originId, !lifecycle || lifecycle.status === 'active');
      for (const change of restore.changes) {
        if (!OPEN_CHANGE_TABLES.includes(change.table)) continue;
        this.db.prepare(`UPDATE ${change.table} SET status = ?, resolved_at = ? WHERE workspace_id = ? AND change_id = ?`)
          .run(change.status, change.resolved_at, workspaceId, change.change_id);
      }
      for (const entity of restore.entities) {
        this.db.prepare('UPDATE entities SET status = ? WHERE workspaceId = ? AND id = ?').run(entity.status, workspaceId, entity.id);
      }
      for (const manifest of restore.manifests) {
        this.db.prepare(`
          UPDATE narrative_context_manifests SET status = ?, updated_at = ?
          WHERE workspace_id = ? AND request_id = ?
        `).run(manifest.status, manifest.updated_at, workspaceId, manifest.request_id);
      }
      this.db.prepare('DELETE FROM narrative_turn_replacements WHERE workspace_id = ? AND replacement_id = ?')
        .run(workspaceId, replacementId);
    })();
    cancelReplacement(this.db, workspaceId, replacementId);
    return true;
  }

  /**
   * Restores every replacement a run left open, newest first. A new run settles them before it
   * reads the story state, so a cancelled run that unwinds late has nothing left to overwrite.
   */
  cancelOpenTurnReplacements(workspaceId?: string): number {
    if (!this.hasTable('narrative_turn_replacements')) return 0;
    const rows = (workspaceId
      ? this.db.prepare('SELECT workspace_id, replacement_id FROM narrative_turn_replacements WHERE workspace_id = ? ORDER BY created_at DESC, rowid DESC').all(workspaceId)
      : this.db.prepare('SELECT workspace_id, replacement_id FROM narrative_turn_replacements ORDER BY created_at DESC, rowid DESC').all()
    ) as Array<{ workspace_id: string; replacement_id: string }>;
    return rows.filter(row => this.cancelTurnReplacement(row.workspace_id, row.replacement_id)).length;
  }

  private originStatus(workspaceId: string, originId: string): string | undefined {
    return (this.db.prepare(`
      SELECT status FROM narrative_origin_lifecycle WHERE workspace_id = ? AND origin_id = ?
    `).get(workspaceId, originId) as { status: string } | undefined)?.status;
  }

  private openChanges(workspaceId: string, origins: string[]): TurnRestorePoint['changes'] {
    const placeholders = origins.map(() => '?').join(', ');
    return OPEN_CHANGE_TABLES.flatMap(table => (this.db.prepare(`
      SELECT change_id, status, resolved_at FROM ${table}
      WHERE workspace_id = ? AND provenance_id IN (${placeholders}) AND status IN ('pending', 'conflicting')
    `).all(workspaceId, ...origins) as Array<{ change_id: string; status: string; resolved_at: number | null }>)
      .map(row => ({ table, ...row })));
  }

  private createdEntityStatuses(workspaceId: string, origins: string[]): TurnRestorePoint['entities'] {
    return this.db.prepare(`
      SELECT id, status FROM entities
      WHERE workspaceId = ? AND id IN (
        SELECT entity_id FROM roleplay_entity_changes
        WHERE workspace_id = ? AND provenance_id IN (${origins.map(() => '?').join(', ')})
          AND entity_id IS NOT NULL AND created_entity = 1
      )
    `).all(workspaceId, workspaceId, ...origins) as TurnRestorePoint['entities'];
  }

  private buildSnapshot(workspaceId: string): TurnSnapshot {
    return {
      settings: this.rows('roleplay_workspace_settings', workspaceId),
      scenes: this.rows('narrative_scenes', workspaceId),
      participants: this.rows('narrative_scene_participants', workspaceId),
      observers: this.rows('narrative_scene_possible_observers', workspaceId),
      objects: this.rows('roleplay_scene_objects', workspaceId),
      nearby: this.hasTable('roleplay_scene_nearby') ? this.rows('roleplay_scene_nearby', workspaceId) : [],
      equipment: this.hasTable('roleplay_equipment') ? this.rows('roleplay_equipment', workspaceId) : [],
      locationInventory: this.hasTable('roleplay_location_inventory') ? this.rows('roleplay_location_inventory', workspaceId) : [],
      resources: this.rows('roleplay_resource_values', workspaceId),
      progress: this.hasTable('roleplay_progress_values') ? this.rows('roleplay_progress_values', workspaceId) : [],
      skills: this.hasTable('roleplay_skill_values') ? this.rows('roleplay_skill_values', workspaceId) : [],
      conditions: this.hasTable('roleplay_conditions') ? this.rows('roleplay_conditions', workspaceId) : [],
      timeState: this.hasTable('roleplay_time_state') ? this.rows('roleplay_time_state', workspaceId) : [],
      timeAdvances: this.hasTable('roleplay_time_advances') ? this.rows('roleplay_time_advances', workspaceId) : [],
      links: (this.db.prepare(`
        SELECT * FROM entity_links WHERE workspaceId = ? AND relType IN ('owned_by', 'carried_by', 'located_in', 'related_to')
      `).all(workspaceId) as Array<Record<string, unknown>>),
      entityIdentities: (this.db.prepare(`
        SELECT id, canonicalName, aliases, last_modified FROM entities WHERE workspaceId = ?
      `).all(workspaceId) as Array<Record<string, unknown>>)
    };
  }

  private restoreTurnSnapshot(workspaceId: string, originId: string): boolean {
    const row = this.db.prepare('SELECT snapshot_json FROM roleplay_turn_snapshots WHERE workspace_id = ? AND origin_id = ?')
      .get(workspaceId, originId) as { snapshot_json: string } | undefined;
    if (!row) return false;
    this.applySnapshot(workspaceId, JSON.parse(row.snapshot_json) as TurnSnapshot);
    return true;
  }

  private normalizeSnapshot(workspaceId: string, snapshot: TurnSnapshot): TurnSnapshot {
    const existing = new Set((this.db.prepare('SELECT id FROM entities WHERE workspaceId = ?').all(workspaceId) as Array<{ id: string }>)
      .map(row => row.id));
    const redirects = new Map(this.hasTable('entity_redirects')
      ? (this.db.prepare('SELECT from_id, to_id FROM entity_redirects WHERE workspace_id = ?').all(workspaceId) as Array<{ from_id: string; to_id: string }>)
        .map(row => [row.from_id, row.to_id] as const)
      : []);
    const resolve = (id: unknown): unknown => {
      if (typeof id !== 'string' || !id) return id;
      const current = redirects.get(id) ?? id;
      return existing.has(current) ? current : null;
    };
    const next: TurnSnapshot = { ...snapshot };
    for (const [key, spec] of Object.entries(SNAPSHOT_ENTITY_COLUMNS)) {
      const rows = snapshot[key];
      if (!rows) continue;
      next[key] = rows.flatMap(row => {
        const copy = { ...row };
        for (const column of spec.required ?? []) {
          if (!(column in copy)) continue;
          copy[column] = resolve(copy[column]);
          if (copy[column] === null) return [];
        }
        for (const column of spec.nullable ?? []) {
          if (column in copy) copy[column] = resolve(copy[column]);
        }
        for (const column of spec.lists ?? []) {
          if (typeof copy[column] !== 'string') continue;
          try {
            const ids = JSON.parse(String(copy[column]));
            if (Array.isArray(ids)) copy[column] = JSON.stringify([...new Set(ids.map(resolve).filter(Boolean))]);
          } catch {
            // A list that no longer parses is restored as it was stored.
          }
        }
        if (key === 'scenes' && copy.perspective_access === 'subjective' && !copy.focal_subject_id) copy.perspective_access = 'omniscient';
        if (key === 'links' && copy.fromId === copy.toId) return [];
        return [copy];
      });
    }
    return next;
  }

  private applySnapshot(workspaceId: string, stored: TurnSnapshot): void {
    const snapshot = this.normalizeSnapshot(workspaceId, stored);
    this.db.transaction(() => {
      this.replaceRows('roleplay_workspace_settings', workspaceId, snapshot.settings ?? []);
      this.db.prepare('DELETE FROM narrative_scene_participants WHERE workspace_id = ?').run(workspaceId);
      this.db.prepare('DELETE FROM narrative_scene_possible_observers WHERE workspace_id = ?').run(workspaceId);
      this.db.prepare('DELETE FROM roleplay_scene_objects WHERE workspace_id = ?').run(workspaceId);
      this.db.prepare('DELETE FROM narrative_scenes WHERE workspace_id = ?').run(workspaceId);
      this.insertRows('narrative_scenes', snapshot.scenes ?? []);
      this.insertRows('narrative_scene_participants', snapshot.participants ?? []);
      this.insertRows('narrative_scene_possible_observers', snapshot.observers ?? []);
      this.insertRows('roleplay_scene_objects', snapshot.objects ?? []);
      // Snapshots taken before these tables were captured leave them as they are.
      for (const [key, table] of [['nearby', 'roleplay_scene_nearby'], ['equipment', 'roleplay_equipment'], ['locationInventory', 'roleplay_location_inventory']] as const) {
        if (snapshot[key] && this.hasTable(table)) this.replaceRows(table, workspaceId, snapshot[key]!);
      }
      this.replaceRows('roleplay_resource_values', workspaceId, snapshot.resources ?? []);
      if (snapshot.progress && this.hasTable('roleplay_progress_values')) this.replaceRows('roleplay_progress_values', workspaceId, snapshot.progress);
      if (snapshot.skills && this.hasTable('roleplay_skill_values')) this.replaceRows('roleplay_skill_values', workspaceId, snapshot.skills);
      if (snapshot.conditions && this.hasTable('roleplay_conditions')) this.replaceRows('roleplay_conditions', workspaceId, snapshot.conditions);
      if (this.hasTable('roleplay_time_state')) {
        this.replaceRows('roleplay_time_state', workspaceId, snapshot.timeState ?? []);
      }
      if (this.hasTable('roleplay_time_advances')) {
        this.replaceRows('roleplay_time_advances', workspaceId, snapshot.timeAdvances ?? []);
      }
      this.db.prepare("DELETE FROM entity_links WHERE workspaceId = ? AND relType IN ('owned_by', 'carried_by', 'located_in', 'related_to')").run(workspaceId);
      this.insertRows('entity_links', snapshot.links ?? []);
      for (const identity of snapshot.entityIdentities ?? []) {
        this.db.prepare(`
          UPDATE entities SET canonicalName = ?, aliases = ?, last_modified = ?
          WHERE workspaceId = ? AND id = ?
        `).run(identity.canonicalName, identity.aliases, identity.last_modified, workspaceId, identity.id);
      }
    })();
  }

  private rows(table: string, workspaceId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM ${table} WHERE workspace_id = ?`).all(workspaceId) as Array<Record<string, unknown>>;
  }

  // A skill a turn created, like an entity it created, leaves the catalog while the turn is undone.
  private syncCreatedSkills(workspaceId: string, originId: string, active: boolean): void {
    if (!this.hasTable('roleplay_skill_changes')) return;
    this.db.prepare(`
      UPDATE roleplay_skills SET status = ?, updated_at = ?
      WHERE workspace_id = ? AND skill_id IN (
        SELECT skill_id FROM roleplay_skill_changes
        WHERE workspace_id = ? AND provenance_id = ? AND kind = 'create' AND status = 'applied'
      )
    `).run(active ? 'confirmed' : 'proposed', Date.now(), workspaceId, workspaceId, originId);
  }

  private hasTable(table: string): boolean {
    return Boolean(this.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(table));
  }

  private replaceRows(table: string, workspaceId: string, rows: Array<Record<string, unknown>>): void {
    this.db.prepare(`DELETE FROM ${table} WHERE workspace_id = ?`).run(workspaceId);
    this.insertRows(table, rows);
  }

  private insertRows(table: string, rows: Array<Record<string, unknown>>): void {
    for (const row of rows) {
      const columns = Object.keys(row);
      if (!columns.length) continue;
      const placeholders = columns.map(() => '?').join(', ');
      this.db.prepare(`INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`).run(...columns.map(column => row[column]));
    }
  }

  // A provisional entity of an active turn is already in the story, so its name counts as known.
  private findExactMatch(workspaceId: string, proposal: NarrativeEntityProposal): EntityRow | undefined {
    return this.exactMatches(workspaceId, proposal, false)[0];
  }

  private exactMatches(workspaceId: string, proposal: NarrativeEntityProposal, confirmedOnly: boolean): EntityRow[] {
    return this.entitiesIn(workspaceId, 'story')
      .filter(row => namedAs(row, proposal) && (!confirmedOnly || row.status !== 'proposed'));
  }

  /**
   * Entities the proposal may be: one waiting for review outside the story under the same name,
   * or one whose longer name holds this one, as Selka Venn holds "Selka".
   */
  private mayAlreadyExist(workspaceId: string, proposal: NarrativeEntityProposal): EntityRow[] {
    const waiting = this.entitiesIn(workspaceId, 'waiting').filter(row => row.type === proposal.type);
    const candidates = [...this.entitiesIn(workspaceId, 'story'), ...waiting];
    const byPart = entitiesNamedInPart(proposal.name, proposal.type, candidates.map(row => ({ ...row, aliases: parseAliases(row.aliases) }))) as EntityRow[];
    const ids = new Set([...waiting.filter(row => namedAs(row, proposal)), ...byPart].map(row => row.id));
    return candidates.filter(row => ids.has(row.id));
  }

  // 'story': confirmed, or provisional from an active turn. 'waiting': proposed outside the story, as by the Tagger.
  private entitiesIn(workspaceId: string, set: 'story' | 'waiting'): EntityRow[] {
    const created = (live: string) => `EXISTS (
      SELECT 1 FROM roleplay_entity_changes changes
      LEFT JOIN narrative_origin_lifecycle lifecycle
        ON lifecycle.workspace_id = changes.workspace_id AND lifecycle.origin_id = changes.provenance_id
      WHERE changes.workspace_id = entities.workspaceId AND changes.entity_id = entities.id AND changes.created_entity = 1 ${live}
    )`;
    const where = set === 'story'
      ? `(status != 'proposed' OR ${created("AND changes.status = 'pending' AND COALESCE(lifecycle.status, 'active') = 'active'")})`
      : `status = 'proposed' AND NOT ${created('')}`;
    return this.db.prepare(`SELECT id, type, canonicalName, aliases, status FROM entities WHERE workspaceId = ? AND ${where}`)
      .all(workspaceId) as EntityRow[];
  }

  // An entity a reverted turn created waits as proposed; the same character arriving again takes it back.
  private findRevivable(workspaceId: string, proposal: NarrativeEntityProposal): EntityRow | undefined {
    return this.revivableMatches(workspaceId, proposal)[0];
  }

  private revivableMatches(workspaceId: string, proposal: NarrativeEntityProposal): EntityRow[] {
    const wanted = new Set([proposal.name, ...(proposal.aliases ?? [])].map(normalizeIdentity).filter(Boolean));
    const rows = this.db.prepare(`
      SELECT DISTINCT entities.id, entities.type, entities.canonicalName, entities.aliases FROM entities
      JOIN roleplay_entity_changes changes
        ON changes.workspace_id = entities.workspaceId AND changes.entity_id = entities.id AND changes.created_entity = 1
      JOIN narrative_origin_lifecycle lifecycle
        ON lifecycle.workspace_id = changes.workspace_id AND lifecycle.origin_id = changes.provenance_id
      WHERE entities.workspaceId = ? AND entities.status = 'proposed' AND entities.type = ? AND lifecycle.status != 'active'
    `).all(workspaceId, proposal.type) as EntityRow[];
    return rows.filter(row => [row.canonicalName, ...parseAliases(row.aliases)].map(normalizeIdentity).some(name => wanted.has(name)));
  }

  private revive(workspaceId: string, entityId: string): void {
    this.db.prepare("UPDATE entities SET status = 'confirmed', last_modified = ? WHERE workspaceId = ? AND id = ?")
      .run(Date.now(), workspaceId, entityId);
  }

  private getIdentityTarget(workspaceId: string, entityId: string): EntityRow | undefined {
    return this.db.prepare(`
      SELECT id, type, canonicalName, aliases, data FROM entities
      WHERE workspaceId = ? AND id = ? AND status != 'proposed'
    `).get(workspaceId, entityId) as EntityRow | undefined;
  }

  private findIdentityCollision(workspaceId: string, entityId: string, names: string[]): EntityRow | undefined {
    const wanted = new Set(names.map(normalizeIdentity).filter(Boolean));
    if (!wanted.size) return undefined;
    const rows = this.db.prepare(`
      SELECT id, type, canonicalName, aliases FROM entities
      WHERE workspaceId = ? AND id != ? AND status != 'proposed'
    `).all(workspaceId, entityId) as EntityRow[];
    return rows.find(row => [row.canonicalName, ...parseAliases(row.aliases)]
      .some(name => wanted.has(normalizeIdentity(name))));
  }

  private applyIdentityUpdate(workspaceId: string, update: StoredNarrativeEntityIdentityUpdate): void {
    const current = this.getIdentityTarget(workspaceId, update.entityId);
    if (!current) throw new Error('Narrative entity identity target was not found.');
    const canonicalName = String(update.canonicalName ?? '').trim() || current.canonicalName;
    const renamed = normalizeIdentity(canonicalName) !== normalizeIdentity(current.canonicalName);
    const aliases = uniqueIdentityValues([
      ...parseAliases(current.aliases),
      ...(update.aliases ?? []),
      ...(renamed ? [current.canonicalName] : [])
    ]).filter(alias => normalizeIdentity(alias) !== normalizeIdentity(canonicalName));
    this.db.prepare(`
      UPDATE entities SET canonicalName = ?, aliases = ?, last_modified = ?
      WHERE workspaceId = ? AND id = ?
    `).run(canonicalName, JSON.stringify(aliases), Date.now(), workspaceId, current.id);
  }

  private withSuggestedContainer(workspaceId: string, proposal: NarrativeEntityProposal, sceneLocationId?: string | null): NarrativeEntityProposal {
    if (proposal.type !== 'Locations' || !sceneLocationId) return proposal;
    const insideId = proposeLocationParent(proposal.size, loadLocationChain(this.db, workspaceId, sceneLocationId));
    return insideId ? { ...proposal, insideId } : proposal;
  }

  private confirmedLocationContainer(workspaceId: string, insideId: string): boolean {
    return Boolean(this.db.prepare(`
      SELECT id FROM entities WHERE workspaceId = ? AND id = ? AND type = 'Locations' AND status != 'proposed'
    `).get(workspaceId, insideId));
  }

  // The container may have been deleted, merged away or left proposed since the turn; a stale
  // suggestion is dropped rather than filing the new place under something that is gone.
  private fileInsideContainer(workspaceId: string, entityId: string, proposal: NarrativeEntityProposal): void {
    if (proposal.type !== 'Locations' || !proposal.insideId || proposal.insideId === entityId) return;
    const container = this.db.prepare(`
      SELECT id FROM entities WHERE workspaceId = ? AND id = ? AND type = 'Locations' AND status != 'proposed'
    `).get(workspaceId, proposal.insideId) as { id: string } | undefined;
    if (!container) return;
    this.db.prepare(`
      INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, label, metadata_json, createdAt)
      VALUES (?, ?, ?, 'inside', ?, NULL, '{}', ?)
    `).run(randomUUID(), workspaceId, entityId, container.id, Date.now());
  }

  private createEntity(workspaceId: string, entityId: string, proposal: NarrativeEntityProposal, provenanceId: string, status: 'confirmed' | 'proposed'): void {
    const now = Date.now();
    const data = withFieldDefaults(this.db, workspaceId, proposal.type, {
      ...natureData(proposal),
      ...(proposal.type === 'Locations' && proposal.size ? { size: proposal.size } : {}),
      ...(proposal.derivedFromId ? { derivedFromId: proposal.derivedFromId } : {}),
      narrativeOrigin: { originId: provenanceId, excerpt: proposal.excerpt },
      needsEnrichment: true
    });
    this.db.prepare(`
      INSERT INTO entities
        (id, workspaceId, type, canonicalName, aliases, lore, loreDocumentId, data, status, createdAt, last_modified)
      VALUES (?, ?, ?, ?, ?, '', NULL, ?, ?, ?, ?)
    `).run(entityId, workspaceId, proposal.type, proposal.name, JSON.stringify(proposal.aliases ?? []), JSON.stringify(data), status, now, now);
    this.fileInsideContainer(workspaceId, entityId, proposal);
    const member = proposal.type === 'Characters' || (proposal.type === 'Creatures' && proposal.scope !== 'group');
    // A group the scene named wins over the template's default race.
    const raceId = proposal.groupId && member ? proposal.groupId : defaultRaceFor(this.db, workspaceId, proposal.type);
    if (raceId) {
      this.db.prepare(`
        INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, label, metadata_json, createdAt)
        VALUES (?, ?, ?, 'is_race', ?, NULL, '{}', ?)
      `).run(randomUUID(), workspaceId, entityId, raceId, now);
    }
    if (status === 'confirmed' && member) applyStartingProfile(this.db, workspaceId, entityId, proposal.startingProfile, provenanceId);
  }

  /** The provisional entity a pending change made, while it is still waiting. */
  private provisionalEntity(workspaceId: string, change: NarrativeEntityChange): string | null {
    if (!change.createdEntity || !change.entityId || change.identityUpdate) return null;
    const row = this.db.prepare("SELECT id FROM entities WHERE workspaceId = ? AND id = ? AND status = 'proposed'")
      .get(workspaceId, change.entityId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  // A provisional entity lived one or a few turns: only the scene, inventory and pending changes can name it.
  private removeProvisional(workspaceId: string, entityId: string): void {
    const now = Date.now();
    for (const table of ['narrative_scene_participants', 'narrative_scene_possible_observers', 'roleplay_scene_objects', 'roleplay_scene_nearby']) {
      if (this.hasTable(table)) this.db.prepare(`DELETE FROM ${table} WHERE workspace_id = ? AND entity_id = ?`).run(workspaceId, entityId);
    }
    if (this.hasTable('narrative_scenes')) this.db.prepare('UPDATE narrative_scenes SET location_id = NULL WHERE workspace_id = ? AND location_id = ?').run(workspaceId, entityId);
    if (this.hasTable('roleplay_equipment')) this.db.prepare('DELETE FROM roleplay_equipment WHERE workspace_id = ? AND (entity_id = ? OR item_id = ?)').run(workspaceId, entityId, entityId);
    if (this.hasTable('roleplay_location_inventory')) this.db.prepare('DELETE FROM roleplay_location_inventory WHERE workspace_id = ? AND (location_id = ? OR item_id = ?)').run(workspaceId, entityId, entityId);
    if (this.hasTable('roleplay_resource_values')) this.db.prepare('DELETE FROM roleplay_resource_values WHERE workspace_id = ? AND target_id = ?').run(workspaceId, entityId);
    if (this.hasTable('roleplay_conditions')) this.db.prepare('DELETE FROM roleplay_conditions WHERE workspace_id = ? AND entity_id = ?').run(workspaceId, entityId);
    for (const table of ['roleplay_resource_changes', 'roleplay_progress_changes', 'roleplay_skill_changes', 'roleplay_condition_changes']) {
      if (this.hasTable(table)) this.db.prepare(`UPDATE ${table} SET status = 'rejected', resolved_at = ? WHERE workspace_id = ? AND entity_id = ? AND status = 'pending'`).run(now, workspaceId, entityId);
    }
    // Later mentions linked to it go with it.
    this.db.prepare(`
      UPDATE roleplay_entity_changes SET status = 'rejected', resolved_at = ?
      WHERE workspace_id = ? AND entity_id = ? AND created_entity = 0 AND status = 'applied'
    `).run(now, workspaceId, entityId);
    this.db.prepare('DELETE FROM entity_links WHERE workspaceId = ? AND (fromId = ? OR toId = ?)').run(workspaceId, entityId, entityId);
    this.db.prepare('DELETE FROM entities WHERE workspaceId = ? AND id = ?').run(workspaceId, entityId);
    retireStoryEntity(this.db, workspaceId, entityId);
  }

  private entityData(workspaceId: string, entityId: string): string | null {
    return (this.db.prepare('SELECT data FROM entities WHERE workspaceId = ? AND id = ?').get(workspaceId, entityId) as { data: string | null } | undefined)?.data ?? null;
  }

  private saveProposal(workspaceId: string, changeId: string, proposal: NarrativeEntityProposal): void {
    this.db.prepare('UPDATE roleplay_entity_changes SET payload_json = ? WHERE workspace_id = ? AND change_id = ?')
      .run(JSON.stringify(proposal), workspaceId, changeId);
  }

  /** References the model gave are kept only when they name something real of the right kind. */
  private withKnownReferences(workspaceId: string, proposal: NarrativeEntityProposal): NarrativeEntityProposal {
    const lookup = (id: string | undefined) => (id ? this.db.prepare(`
      SELECT type, data FROM entities WHERE workspaceId = ? AND id = ? AND status != 'proposed'
    `).get(workspaceId, id) as { type: string; data: string | null } | undefined : undefined);
    const group = lookup(proposal.groupId);
    const isGroup = Boolean(group && (group.type === 'Races' || (group.type === 'Creatures' && parseObject(group.data).scope === 'group')));
    const { groupId: _groupId, derivedFromId: _derivedFromId, ...rest } = proposal;
    return {
      ...rest,
      ...(isGroup ? { groupId: proposal.groupId } : {}),
      ...(lookup(proposal.derivedFromId) ? { derivedFromId: proposal.derivedFromId } : {})
    };
  }

  private saveChange(
    workspaceId: string,
    changeId: string,
    entityId: string | null,
    createdEntity: boolean,
    proposal: NarrativeEntityProposal,
    status: NarrativeEntityChange['status'],
    provenanceId: string,
    identityUpdate?: StoredNarrativeEntityIdentityUpdate
  ): NarrativeEntityChange {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO roleplay_entity_changes
        (workspace_id, change_id, entity_id, created_entity, payload_json, status, provenance_id, created_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(workspaceId, changeId, entityId, createdEntity ? 1 : 0, JSON.stringify(identityUpdate ? { ...proposal, changeKind: 'identity-update', identityUpdate } : proposal), status, provenanceId, now, status === 'pending' || status === 'conflicting' ? null : now);
    return this.getChange(workspaceId, changeId)!;
  }

  private updateStatus(workspaceId: string, changeId: string, status: NarrativeEntityChange['status'], entityId: string | null, createdEntity = false): void {
    this.db.prepare(`
      UPDATE roleplay_entity_changes
      SET status = ?, entity_id = COALESCE(?, entity_id), created_entity = ?, resolved_at = ?
      WHERE workspace_id = ? AND change_id = ?
    `).run(status, entityId, createdEntity ? 1 : 0, Date.now(), workspaceId, changeId);
  }

  private getChange(workspaceId: string, changeId: string): NarrativeEntityChange | undefined {
    const row = this.db.prepare(`
      SELECT * FROM roleplay_entity_changes WHERE workspace_id = ? AND change_id = ?
    `).get(workspaceId, changeId) as Record<string, unknown> | undefined;
    return row ? hydrateChange(row) : undefined;
  }
}

function normalizeProposal(input: NarrativeEntityProposal): NarrativeEntityProposal {
  const referenceId = String(input.referenceId ?? '').trim();
  const name = String(input.name ?? '').trim();
  if (!referenceId || !name) throw new Error('Narrative entity reference and name are required.');
  if (!['Characters', 'Creatures', 'Locations', 'Items', 'Races', 'Factions'].includes(input.type)) throw new Error('Narrative entity type is not supported.');
  const text = (value: unknown) => String(value ?? '').trim();
  return {
    referenceId,
    name,
    type: input.type,
    aliases: [...new Set((input.aliases ?? []).map(value => String(value).trim()).filter(Boolean))],
    description: String(input.description ?? '').trim(),
    excerpt: String(input.excerpt ?? '').trim().slice(0, 500),
    confidence: Math.max(0, Math.min(1, Number(input.confidence) || 0)),
    decision: ['new', 'ambiguous', 'conflicting'].includes(input.decision) ? input.decision : 'ambiguous',
    identityEstablished: input.identityEstablished === true,
    reason: String(input.reason ?? '').trim(),
    ...(
      input.type === 'Characters' || input.type === 'Creatures'
        ? { scenePresence: ['participant', 'observer', 'nearby', 'absent'].includes(String(input.scenePresence))
            ? input.scenePresence
            : 'absent' }
        : {}
    ),
    ...(input.type === 'Items' ? { itemNature: input.itemNature === 'type' ? 'type' : 'unique' } : {}),
    ...(input.type === 'Creatures' ? { scope: input.scope === 'group' ? 'group' : 'individual' } : {}),
    ...(text(input.groupId) ? { groupId: text(input.groupId) } : {}),
    ...(text(input.derivedFromId) ? { derivedFromId: text(input.derivedFromId) } : {}),
    ...(classificationDoubt(input) ? { classificationDoubt: true } : {}),
    // The container is worked out from the scene, never taken from the model's output.
    ...(input.type === 'Locations' && normalizeLocationSize(input.size) ? { size: normalizeLocationSize(input.size)! } : {})
  };
}

/**
 * One being or a kind, a named or an ordinary item: the interpreter's own doubt, or a choice that
 * contradicts what it said about the thing, sends the proposal to the user.
 */
function classificationDoubt(input: NarrativeEntityProposal): boolean {
  if (input.classificationDoubt === true) return true;
  if (input.type === 'Items') return (input.itemNature === 'type') === (input.identityEstablished === true);
  if (input.type === 'Creatures' && input.scope === 'group') {
    return input.scenePresence === 'participant' && input.identityEstablished !== true;
  }
  return false;
}

function classified(proposal: NarrativeEntityProposal, choice: NarrativeEntityClassification): NarrativeEntityProposal {
  if (proposal.type === 'Items' && (choice.itemNature === 'unique' || choice.itemNature === 'type') && choice.itemNature !== proposal.itemNature) {
    return { ...proposal, itemNature: choice.itemNature, classificationDoubt: false };
  }
  if (proposal.type === 'Creatures' && (choice.scope === 'individual' || choice.scope === 'group') && choice.scope !== proposal.scope) {
    return { ...proposal, scope: choice.scope, classificationDoubt: false };
  }
  return proposal;
}

function otherReading(proposal: NarrativeEntityProposal): NarrativeEntityProposal {
  if (proposal.type === 'Items') return { ...proposal, itemNature: proposal.itemNature === 'type' ? 'unique' : 'type' };
  if (proposal.type === 'Creatures') return { ...proposal, scope: proposal.scope === 'group' ? 'individual' : 'group' };
  return proposal;
}

function natureData(proposal: NarrativeEntityProposal): Record<string, unknown> {
  if (proposal.type === 'Creatures') return { scope: proposal.scope === 'group' ? 'group' : 'individual' };
  if (proposal.type === 'Items') return { itemNature: proposal.itemNature ?? 'unique' };
  return {};
}

function normalizeIdentityUpdate(input: NarrativeEntityIdentityUpdate): NarrativeEntityIdentityUpdate {
  const referenceId = String(input.referenceId ?? '').trim();
  const entityId = String(input.entityId ?? '').trim();
  if (!referenceId || !entityId) throw new Error('Narrative identity update reference and entity are required.');
  return {
    referenceId,
    entityId,
    canonicalName: String(input.canonicalName ?? '').trim() || undefined,
    aliases: uniqueIdentityValues(input.aliases ?? []),
    excerpt: String(input.excerpt ?? '').trim().slice(0, 500),
    confidence: Math.max(0, Math.min(1, Number(input.confidence) || 0)),
    identityEstablished: input.identityEstablished === true,
    reason: String(input.reason ?? '').trim()
  };
}

function identityUpdateProposal(entity: EntityRow, update: StoredNarrativeEntityIdentityUpdate, conflicting: boolean): NarrativeEntityProposal {
  const canonicalName = update.canonicalName || entity.canonicalName;
  return {
    referenceId: update.referenceId,
    name: canonicalName,
    type: entity.type as NarrativeEntityType,
    aliases: update.aliases ?? [],
    description: update.reason || (update.canonicalName
      ? `${entity.canonicalName} is identified as ${canonicalName}.`
      : `${entity.canonicalName} gains a new alias.`),
    excerpt: update.excerpt,
    confidence: update.confidence,
    decision: conflicting ? 'conflicting' : 'new',
    identityEstablished: update.identityEstablished,
    reason: update.reason
  };
}

function hydrateChange(row: Record<string, unknown>): NarrativeEntityChange {
  const payload = JSON.parse(String(row.payload_json)) as NarrativeEntityProposal & {
    changeKind?: string;
    identityUpdate?: StoredNarrativeEntityIdentityUpdate;
  };
  return {
    id: String(row.change_id),
    entityId: row.entity_id ? String(row.entity_id) : null,
    createdEntity: Boolean(row.created_entity),
    proposal: payload,
    ...(payload.changeKind === 'identity-update' && payload.identityUpdate ? { identityUpdate: payload.identityUpdate } : {}),
    status: String(row.status) as NarrativeEntityChange['status'],
    provenanceId: String(row.provenance_id),
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at)
  };
}

function namedAs(row: EntityRow, proposal: NarrativeEntityProposal): boolean {
  const wanted = new Set([proposal.name, ...(proposal.aliases ?? [])].map(normalizeIdentity).filter(Boolean));
  return [row.canonicalName, ...parseAliases(row.aliases)].some(name => wanted.has(normalizeIdentity(name)));
}

function parseAliases(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function parseObject(value?: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function uniqueIdentityValues(values: unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const text = String(value ?? '').trim();
    const normalized = normalizeIdentity(text);
    if (!text || !normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(text);
  }
  return result;
}

function normalizeIdentity(value: string): string {
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function parseOrigins(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}
