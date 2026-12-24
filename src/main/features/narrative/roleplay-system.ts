import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { normalizeEntityCreationPolicy, type EntityCreationPolicy } from '../../../shared/entity-creation-policy';
import type { Scene } from '../../../narrative/contracts';
import { NarrativeSceneRepository } from '../../../narrative/scenes';
import { requireUniqueName, ruleKey } from './rule-keys';

export type RoleplayUpdatePolicy = 'manual' | 'review' | 'automatic';
export type RoleplayTargetType = 'entity' | 'race' | 'species';
export type RoleplayResourceScope = 'everyone' | 'chosen';
export type RoleplayChangeSource = 'manual' | 'ai' | 'time' | 'level';

export interface RoleplaySettings {
  workspaceId: string;
  playerEntityId: string | null;
  locationEntityId: string | null;
  activeSceneId: string | null;
  scenarioName: string;
  scenarioSummary: string;
  defaultUpdatePolicy: RoleplayUpdatePolicy;
  autoApplyAll: boolean;
  entityCreation: EntityCreationPolicy;
}

export interface RoleplayResourceDefinition {
  id: string;
  workspaceId: string;
  key: string;
  name: string;
  description: string;
  color: string;
  minimum: number;
  /** The maximum at level 1, before a race, a species or a character's own adjustment. */
  maximum: number;
  startsFull: boolean;
  growthPerLevel: number;
  refillOnLevelUp: boolean;
  aiChangesMaximum: boolean;
  maximumRule: string;
  unit: string;
  /** Always every actor kind; kept so packages and older rows keep their shape. */
  appliesTo: string[];
  updatePolicy: RoleplayUpdatePolicy;
  position: number;
  enabled: boolean;
  scope: RoleplayResourceScope;
  lowestEffect: string;
  timeRate: number;
  timeDirection: 'recovers' | 'drains';
  timePeriod: 'hour' | 'day';
  /** Given back for each hour of sleep, and for each hour of rest awake; applied by the clock. */
  sleepRate: number;
  restRate: number;
  /** Decimal places a value keeps: 0 for whole numbers, 1 for tenths. */
  decimals: ResourceDecimals;
}

export type ResourceDecimals = 0 | 1;

/** How one character's maximum is made: base, growth for each level past the first, adjustment. */
export interface ResourceMaximumParts {
  base: number;
  growth: number;
  level: number;
  levelBonus: number;
  adjustment: number;
  /** The race or species whose base or growth replaces the resource's own. */
  groupId: string | null;
  groupType: 'race' | 'species' | null;
  groupName: string | null;
  baseFromGroup: boolean;
  growthFromGroup: boolean;
}

export interface EntityResourceState extends RoleplayResourceDefinition {
  definitionId: string;
  current: number;
  maximum: number;
  parts: ResourceMaximumParts;
}

export interface RoleplaySceneState {
  id: string;
  locationId: string | null;
  participantIds: string[];
  possibleObserverIds: string[];
  nearbyIds: string[];
  objectIds: string[];
  perspective: Scene['perspective'];
  position: Scene['position'];
}

export interface RoleplayScenePatch {
  locationId?: string | null;
  participantIds?: string[];
  possibleObserverIds?: string[];
  nearbyIds?: string[];
  objectIds?: string[];
}

export interface RoleplaySceneChange {
  id: string;
  workspaceId: string;
  patch: RoleplayScenePatch;
  status: 'pending' | 'applied' | 'rejected';
  source: 'manual' | 'ai';
  provenanceId: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface RoleplayInventoryPatch {
  itemId: string;
  holderId?: string | null;
  fromHolderId?: string | null;
  toHolderId?: string | null;
  fromLocationId?: string | null;
  locationId?: string | null;
  quantity?: number;
  equipped?: boolean;
}

export interface RoleplayInventoryItem {
  itemId: string;
  name: string;
  nature: 'unique' | 'type';
  quantity: number;
  equipped: boolean;
  data: Record<string, unknown>;
}

export interface RoleplayLocationBackground {
  locationId: string;
  imagePath: string | null;
  sourceLocationId: string | null;
  inherited: boolean;
}

export interface RoleplayInventoryChange {
  id: string;
  workspaceId: string;
  patch: RoleplayInventoryPatch;
  status: 'pending' | 'applied' | 'rejected';
  source: 'manual' | 'ai';
  provenanceId: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

/**
 * A stored row. A character's holds the current value (empty until something moves it) and their
 * adjustment; a race's or species' holds its own base and growth, empty where the resource's apply.
 */
export interface RoleplayResourceAssignment {
  definitionId: string;
  targetType: RoleplayTargetType;
  targetId: string;
  current: number | null;
  adjustment: number;
  base: number | null;
  growth: number | null;
}

export interface ResourceValuePatch {
  current?: number | null;
  adjustment?: number;
  base?: number | null;
  growth?: number | null;
}

/** A change names either the value to set or the amount to move it by; `maximumDelta` moves the adjustment. */
export interface ResourceChangeInput {
  id: string;
  workspaceId: string;
  definitionId: string;
  entityId: string;
  value?: number;
  delta?: number;
  maximumDelta?: number;
  reason?: string;
  source: RoleplayChangeSource;
  provenanceId?: string;
}

export interface RoleplayResourceChange {
  id: string; workspaceId: string; definitionId: string; entityId: string;
  previousValue: number; nextValue: number; delta: number | null; maximumDelta: number;
  reason: string; status: 'pending' | 'applied' | 'rejected';
  source: RoleplayChangeSource; provenanceId: string | null; createdAt: number; resolvedAt: number | null;
}

interface DefinitionRow {
  workspace_id: string; definition_id: string; resource_key: string; name: string;
  description: string; color: string; minimum: number; maximum: number;
  starts_full: number; unit: string; applies_to_json: string; update_policy: RoleplayUpdatePolicy;
  position: number; enabled: number; scope?: string; lowest_effect?: string; time_rate?: number;
  time_direction?: string; time_period?: string; growth_per_level?: number; refill_on_level_up?: number;
  ai_changes_maximum?: number; maximum_rule?: string; decimals?: number;
  sleep_rate?: number; rest_rate?: number;
}

interface ValueRow {
  target_id: string; current_value: number | null; adjustment: number; base_value: number | null; growth_value: number | null;
  time_remainder?: number | null; time_origin_id?: string | null;
}

interface Group { id: string; type: 'race' | 'species'; name: string }

const LEVEL = '__level';
const ACTOR_TYPES = ['Characters', 'Creatures'];

export class RoleplaySystem {
  constructor(private readonly db: Database.Database) {}

  getSettings(workspaceId: string): RoleplaySettings {
    const row = this.db.prepare('SELECT * FROM roleplay_workspace_settings WHERE workspace_id = ?')
      .get(workspaceId) as Record<string, unknown> | undefined;
    return {
      workspaceId,
      playerEntityId: String(row?.player_entity_id ?? '') || null,
      locationEntityId: String(row?.location_entity_id ?? '') || null,
      activeSceneId: String(row?.active_scene_id ?? '') || null,
      scenarioName: String(row?.scenario_name ?? ''),
      scenarioSummary: String(row?.scenario_summary ?? ''),
      defaultUpdatePolicy: normalizePolicy(row?.default_update_policy),
      autoApplyAll: Number(row?.auto_apply_all ?? 0) === 1,
      entityCreation: normalizeEntityCreationPolicy(row?.entity_creation_json)
    };
  }

  saveSettings(workspaceId: string, input: Partial<Omit<RoleplaySettings, 'workspaceId'>>): RoleplaySettings {
    const current = this.getSettings(workspaceId);
    const next = { ...current, ...input, workspaceId };
    this.validateReference(workspaceId, next.playerEntityId, ['Characters', 'Creatures']);
    this.validateReference(workspaceId, next.locationEntityId, ['Locations']);
    this.db.prepare(`
      INSERT INTO roleplay_workspace_settings (
        workspace_id, player_entity_id, location_entity_id, active_scene_id,
        scenario_name, scenario_summary, default_update_policy, entity_creation_json, auto_apply_all, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET
        player_entity_id = excluded.player_entity_id,
        location_entity_id = excluded.location_entity_id,
        active_scene_id = excluded.active_scene_id,
        scenario_name = excluded.scenario_name,
        scenario_summary = excluded.scenario_summary,
        default_update_policy = excluded.default_update_policy,
        entity_creation_json = excluded.entity_creation_json,
        auto_apply_all = excluded.auto_apply_all,
        updated_at = excluded.updated_at
    `).run(workspaceId, next.playerEntityId, next.locationEntityId, next.activeSceneId,
      next.scenarioName, next.scenarioSummary, normalizePolicy(next.defaultUpdatePolicy),
      JSON.stringify(normalizeEntityCreationPolicy(next.entityCreation)), next.autoApplyAll ? 1 : 0, Date.now());
    if (Object.hasOwn(input, 'playerEntityId')) {
      const repository = new NarrativeSceneRepository(this.db);
      const scene = repository.getActive(workspaceId);
      if (scene) this.saveScene(workspaceId, {
        participantIds: next.playerEntityId
          ? unique([next.playerEntityId, ...scene.participantIds])
          : scene.participantIds,
        possibleObserverIds: next.playerEntityId
          ? scene.possibleObserverIds.filter(id => id !== next.playerEntityId)
          : scene.possibleObserverIds
      });
    }
    return this.getSettings(workspaceId);
  }

  getScene(workspaceId: string): RoleplaySceneState | null {
    const scene = new NarrativeSceneRepository(this.db).getActive(workspaceId);
    if (!scene) return null;
    const objectIds = (this.db.prepare(`
      SELECT entity_id FROM roleplay_scene_objects
      WHERE workspace_id = ? AND scene_id = ? ORDER BY ordinal
    `).all(workspaceId, scene.id) as Array<{ entity_id: string }>).map(row => row.entity_id);
    const nearbyIds = (this.db.prepare(`
      SELECT entity_id FROM roleplay_scene_nearby
      WHERE workspace_id = ? AND scene_id = ? ORDER BY ordinal
    `).all(workspaceId, scene.id) as Array<{ entity_id: string }>).map(row => row.entity_id);
    return {
      id: scene.id,
      locationId: scene.locationId ?? null,
      participantIds: scene.participantIds,
      possibleObserverIds: scene.possibleObserverIds,
      nearbyIds,
      objectIds,
      perspective: scene.perspective,
      position: scene.position
    };
  }

  // A story move leaves the cast behind. A user picking the location corrects where the
  // scene already is, so `keepCast` carries the people over; objects stay with the room.
  saveScene(workspaceId: string, patch: RoleplayScenePatch, options: { keepCast?: boolean } = {}): RoleplaySceneState {
    const settings = this.getSettings(workspaceId);
    const current = this.getScene(workspaceId);
    const locationId = patch.locationId === undefined ? current?.locationId ?? settings.locationEntityId : patch.locationId;
    const locationChanged = patch.locationId !== undefined && patch.locationId !== current?.locationId;
    const castReset = locationChanged && !options.keepCast;
    // Ids carried over from the current scene may name an entity removed since (a provisional
    // one rejected in review); they are dropped so they never block an unrelated change.
    const carried = (ids: string[] | undefined, types: string[]) =>
      (ids ?? []).filter(id => this.referenceResolves(workspaceId, id, types));
    const people = ['Characters', 'Creatures'];
    const participantIds = unique([
      ...compact([settings.playerEntityId]),
      ...(patch.participantIds ?? (castReset ? [] : carried(current?.participantIds, people)))
    ]);
    const possibleObserverIds = unique(patch.possibleObserverIds ?? (castReset ? [] : carried(current?.possibleObserverIds, people)))
      .filter(id => id !== settings.playerEntityId && !participantIds.includes(id));
    const nearbyIds = unique(patch.nearbyIds ?? (castReset ? [] : carried(current?.nearbyIds, people)))
      .filter(id => id !== settings.playerEntityId && !participantIds.includes(id) && !possibleObserverIds.includes(id));
    const objectIds = unique(patch.objectIds ?? (locationChanged ? [] : carried(current?.objectIds, ['Items'])));
    this.validateReference(workspaceId, locationId, ['Locations']);
    participantIds.forEach(id => this.validateReference(workspaceId, id, ['Characters', 'Creatures']));
    possibleObserverIds.forEach(id => this.validateReference(workspaceId, id, ['Characters', 'Creatures']));
    nearbyIds.forEach(id => this.validateReference(workspaceId, id, ['Characters', 'Creatures']));
    objectIds.forEach(id => this.validateReference(workspaceId, id, ['Items']));
    const repository = new NarrativeSceneRepository(this.db);
    const position = current?.position ?? { sequence: this.nextSceneSequence(workspaceId) };
    const scene: Scene = {
      id: current?.id ?? randomUUID(),
      projectId: workspaceId,
      status: 'active',
      ...(locationId ? { locationId } : {}),
      participantIds,
      possibleObserverIds,
      perspective: settings.playerEntityId
        ? { access: 'subjective', focalSubjectId: settings.playerEntityId }
        : { access: 'omniscient' },
      position
    };
    const saved = current ? repository.updateActive(scene) : repository.save(scene);
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM roleplay_scene_objects WHERE workspace_id = ? AND scene_id = ?')
        .run(workspaceId, saved.id);
      const insert = this.db.prepare(`
        INSERT INTO roleplay_scene_objects (workspace_id, scene_id, entity_id, ordinal)
        VALUES (?, ?, ?, ?)
      `);
      objectIds.forEach((entityId, ordinal) => insert.run(workspaceId, saved.id, entityId, ordinal));
      this.db.prepare('DELETE FROM roleplay_scene_nearby WHERE workspace_id = ? AND scene_id = ?')
        .run(workspaceId, saved.id);
      const insertNearby = this.db.prepare(`
        INSERT INTO roleplay_scene_nearby (workspace_id, scene_id, entity_id, ordinal)
        VALUES (?, ?, ?, ?)
      `);
      nearbyIds.forEach((entityId, ordinal) => insertNearby.run(workspaceId, saved.id, entityId, ordinal));
      this.saveSettings(workspaceId, { activeSceneId: saved.id, locationEntityId: locationId });
    })();
    return this.getScene(workspaceId)!;
  }

  listDefinitions(workspaceId: string): RoleplayResourceDefinition[] {
    const rows = this.db.prepare(`
      SELECT * FROM roleplay_resource_definitions
      WHERE workspace_id = ? ORDER BY position, name COLLATE NOCASE
    `).all(workspaceId) as DefinitionRow[];
    return rows.map(hydrateDefinition);
  }

  listAssignments(workspaceId: string): RoleplayResourceAssignment[] {
    return (this.db.prepare(`
      SELECT definition_id, target_type, target_id, current_value, adjustment, base_value, growth_value
      FROM roleplay_resource_values WHERE workspace_id = ?
      ORDER BY target_type, target_id, definition_id
    `).all(workspaceId) as Array<Record<string, unknown>>).map(row => ({
      definitionId: String(row.definition_id),
      targetType: String(row.target_type) as RoleplayTargetType,
      targetId: String(row.target_id),
      current: nullableNumber(row.current_value),
      adjustment: Number(row.adjustment ?? 0),
      base: nullableNumber(row.base_value),
      growth: nullableNumber(row.growth_value)
    }));
  }

  saveDefinition(
    workspaceId: string,
    input: Partial<RoleplayResourceDefinition> & Pick<RoleplayResourceDefinition, 'name' | 'key' | 'color' | 'minimum' | 'maximum' | 'updatePolicy'>
  ): RoleplayResourceDefinition {
    const scope: RoleplayResourceScope = input.scope === 'chosen' ? 'chosen' : 'everyone';
    // Characters and specific beings are both actors, so a resource never tells them apart.
    const appliesTo = ACTOR_TYPES;
    const others = this.listDefinitions(workspaceId);
    requireUniqueName(input.name, others, input.id, 'a resource');
    const previous = input.id ? others.find(definition => definition.id === input.id) : undefined;
    const key = ruleKey({ name: input.name, givenKey: input.key, previous, taken: others.map(definition => definition.key), prefix: 'resource' });
    validateDefinition({ ...input, key });
    const id = input.id || randomUUID();
    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO roleplay_resource_definitions (
          workspace_id, definition_id, resource_key, name, description, color,
          minimum, maximum, starts_full, unit, applies_to_json, update_policy,
          position, enabled, scope, lowest_effect, time_rate, time_direction, time_period,
          growth_per_level, refill_on_level_up, ai_changes_maximum, maximum_rule, decimals,
          sleep_rate, rest_rate, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id, definition_id) DO UPDATE SET
          resource_key = excluded.resource_key, name = excluded.name,
          description = excluded.description, color = excluded.color,
          minimum = excluded.minimum, maximum = excluded.maximum,
          starts_full = excluded.starts_full, unit = excluded.unit,
          applies_to_json = excluded.applies_to_json, update_policy = excluded.update_policy,
          position = excluded.position, enabled = excluded.enabled, scope = excluded.scope,
          lowest_effect = excluded.lowest_effect, time_rate = excluded.time_rate,
          time_direction = excluded.time_direction, time_period = excluded.time_period,
          growth_per_level = excluded.growth_per_level, refill_on_level_up = excluded.refill_on_level_up,
          ai_changes_maximum = excluded.ai_changes_maximum, maximum_rule = excluded.maximum_rule,
          decimals = excluded.decimals, sleep_rate = excluded.sleep_rate,
          rest_rate = excluded.rest_rate, updated_at = excluded.updated_at
      `).run(workspaceId, id, key, input.name.trim(), input.description?.trim() || '', input.color,
        input.minimum, input.maximum, input.startsFull === false ? 0 : 1, input.unit?.trim() || '', JSON.stringify(appliesTo),
        input.updatePolicy, input.position ?? 0, input.enabled === false ? 0 : 1, scope,
        input.lowestEffect?.trim() || '', Math.max(0, Number(input.timeRate) || 0),
        input.timeDirection === 'drains' ? 'drains' : 'recovers', input.timePeriod === 'day' ? 'day' : 'hour',
        Number(input.growthPerLevel) || 0, input.refillOnLevelUp ? 1 : 0,
        input.aiChangesMaximum ? 1 : 0, input.maximumRule?.trim() || '', normalizeDecimals(input.decimals),
        Math.max(0, Number(input.sleepRate) || 0), Math.max(0, Number(input.restRate) || 0), Date.now());
      // A lower base or growth leaves no one above their new maximum; fewer decimals round what is stored.
      this.roundStoredCurrents(workspaceId, id);
      this.clampStoredCurrents(workspaceId, id);
    })();
    return this.requireDefinition(workspaceId, id);
  }

  deleteDefinition(workspaceId: string, definitionId: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM roleplay_resource_changes WHERE workspace_id = ? AND definition_id = ?')
        .run(workspaceId, definitionId);
      this.db.prepare('DELETE FROM roleplay_resource_definitions WHERE workspace_id = ? AND definition_id = ?')
        .run(workspaceId, definitionId);
      // A condition tied to this resource keeps its other ways to start and end.
      const hasConditions = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'roleplay_condition_definitions'").get();
      if (hasConditions) {
        this.db.prepare(`
          UPDATE roleplay_condition_definitions SET trigger_definition_id = NULL, trigger_below_percent = NULL, updated_at = ?
          WHERE workspace_id = ? AND trigger_definition_id = ?
        `).run(Date.now(), workspaceId, definitionId);
      }
    })();
  }

  /**
   * Writes the given parts of one row and keeps the rest. A character takes `current` and
   * `adjustment`; a race or species takes `base` and `growth`, where null means the resource's own.
   */
  setTargetValue(
    workspaceId: string,
    definitionId: string,
    targetType: RoleplayTargetType,
    targetId: string,
    patch: ResourceValuePatch
  ): void {
    const definition = this.requireDefinition(workspaceId, definitionId);
    this.validateTarget(workspaceId, targetType, targetId);
    const stored = this.getValue(workspaceId, definitionId, targetType, targetId);
    const next = {
      current: patch.current === undefined ? stored?.current_value ?? null : finiteOrNull(patch.current),
      adjustment: patch.adjustment === undefined ? Number(stored?.adjustment ?? 0) : Number(patch.adjustment) || 0,
      base: patch.base === undefined ? stored?.base_value ?? null : finiteOrNull(patch.base),
      growth: patch.growth === undefined ? stored?.growth_value ?? null : finiteOrNull(patch.growth)
    };
    if (targetType === 'entity') {
      next.base = null;
      next.growth = null;
      next.adjustment = Math.round(next.adjustment * 100) / 100;
      if (next.current !== null) next.current = roundToDecimals(next.current, definition.decimals);
    } else {
      next.current = null;
      next.adjustment = 0;
      if (next.base !== null && next.base <= definition.minimum) throw new Error(`${definition.name} needs a base above its lowest.`);
    }
    this.db.transaction(() => {
      // Under "everyone" an empty row says nothing; under "chosen" the row itself gives the resource.
      const empty = next.current === null && next.adjustment === 0 && next.base === null && next.growth === null;
      if (empty && definition.scope !== 'chosen') {
        this.removeTargetValue(workspaceId, definitionId, targetType, targetId);
      } else {
        this.db.prepare(`
          INSERT INTO roleplay_resource_values (
            workspace_id, definition_id, target_type, target_id,
            current_value, adjustment, base_value, growth_value, version, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          ON CONFLICT(workspace_id, definition_id, target_type, target_id) DO UPDATE SET
            current_value = excluded.current_value, adjustment = excluded.adjustment,
            base_value = excluded.base_value, growth_value = excluded.growth_value,
            version = roleplay_resource_values.version + 1, updated_at = excluded.updated_at
        `).run(workspaceId, definitionId, targetType, targetId, next.current, next.adjustment, next.base, next.growth, Date.now());
        // A value set by hand starts clean; time banked before it no longer applies.
        if (patch.current !== undefined) {
          this.db.prepare(`
            UPDATE roleplay_resource_values SET time_remainder = 0
            WHERE workspace_id = ? AND definition_id = ? AND target_type = ? AND target_id = ?
          `).run(workspaceId, definitionId, targetType, targetId);
        }
      }
      this.clampStoredCurrents(workspaceId, definitionId);
    })();
  }

  setTargetValues(
    workspaceId: string,
    definitionId: string,
    targetType: RoleplayTargetType,
    targetIds: string[],
    patch: ResourceValuePatch
  ): void {
    if (!targetIds.length) throw new Error('Select at least one roleplay target.');
    this.db.transaction(() => {
      unique(targetIds).forEach(targetId => this.setTargetValue(workspaceId, definitionId, targetType, targetId, patch));
    })();
  }

  removeTargetValue(workspaceId: string, definitionId: string, targetType: RoleplayTargetType, targetId: string): void {
    this.db.prepare(`
      DELETE FROM roleplay_resource_values
      WHERE workspace_id = ? AND definition_id = ? AND target_type = ? AND target_id = ?
    `).run(workspaceId, definitionId, targetType, targetId);
  }

  listEntityResources(workspaceId: string, entityId: string): EntityResourceState[] {
    const entity = this.requireEntity(workspaceId, entityId);
    const group = this.groupOf(workspaceId, entityId);
    const level = this.levelOf(workspaceId, entityId);
    return this.listDefinitions(workspaceId).flatMap(definition => {
      if (!definition.enabled || !ACTOR_TYPES.includes(entity.type)) return [];
      const own = this.getValue(workspaceId, definition.id, 'entity', entityId);
      const fromGroup = group ? this.getValue(workspaceId, definition.id, group.type, group.id) : undefined;
      // A chosen resource exists only where someone gave it: the character, their race or species.
      if (definition.scope === 'chosen' && !own && !fromGroup) return [];
      const parts = maximumParts(definition, own, fromGroup, group, level);
      const maximum = maximumOf(definition, parts);
      const current = settleValue(own?.current_value ?? (definition.startsFull ? maximum : definition.minimum), definition, maximum);
      return [{ ...definition, definitionId: definition.id, current, maximum, parts }];
    });
  }

  /**
   * Who has one resource through their own row: races and species with their base and growth,
   * characters with their adjustment and where they stand now.
   */
  listHolders(workspaceId: string, definitionId: string) {
    this.requireDefinition(workspaceId, definitionId);
    const rows = this.listAssignments(workspaceId).filter(row => row.definitionId === definitionId);
    const names = new Map((this.db.prepare(`
      SELECT id, canonicalName AS name FROM entities WHERE workspaceId = ? AND status != 'proposed'
    `).all(workspaceId) as Array<{ id: string; name: string }>).map(row => [row.id, row.name]));
    const members = this.db.prepare(`
      SELECT COUNT(*) AS count FROM entity_links AS links
      JOIN entities AS member ON member.id = links.fromId AND member.workspaceId = links.workspaceId
      WHERE links.workspaceId = ? AND links.toId = ? AND links.relType = 'is_race' AND member.status != 'proposed'
    `);
    const groups = rows.filter(row => row.targetType !== 'entity' && names.has(row.targetId)).map(row => ({
      targetType: row.targetType as 'race' | 'species', targetId: row.targetId, name: names.get(row.targetId)!,
      base: row.base, growth: row.growth, members: Number((members.get(workspaceId, row.targetId) as { count: number }).count)
    }));
    const characters = rows.filter(row => row.targetType === 'entity' && names.has(row.targetId)).flatMap(row => {
      let state: EntityResourceState | undefined;
      try {
        state = this.listEntityResources(workspaceId, row.targetId).find(item => item.definitionId === definitionId);
      } catch {
        return [];
      }
      return state ? [{
        entityId: row.targetId, name: names.get(row.targetId)!, current: state.current, maximum: state.maximum,
        adjustment: row.adjustment, level: state.parts.level, groupName: state.parts.groupName
      }] : [];
    });
    return { groups, characters };
  }

  /**
   * After a level change: a higher maximum refills where the resource says so, and a lower one
   * brings down a stored value above it. Returns each resource whose maximum moved, for History.
   */
  settleLevelChange(workspaceId: string, entityId: string, before: EntityResourceState[]): string[] {
    const previous = new Map(before.map(state => [state.definitionId, state]));
    const moved: string[] = [];
    for (const state of this.listEntityResources(workspaceId, entityId)) {
      const was = previous.get(state.definitionId);
      if (!was || was.maximum === state.maximum) continue;
      const stored = this.getValue(workspaceId, state.definitionId, 'entity', entityId)?.current_value ?? null;
      const refill = state.maximum > was.maximum && state.refillOnLevelUp && state.current < state.maximum;
      if (refill || (stored !== null && stored > state.maximum)) {
        this.writeEntityValue(workspaceId, state.definitionId, entityId, { current: state.maximum });
      }
      moved.push(`${state.name} ${formatAmount(was.maximum)} → ${formatAmount(state.maximum)}${refill ? ', refilled' : ''}`);
    }
    return moved;
  }

  proposeChange(input: ResourceChangeInput): RoleplayResourceChange {
    const existing = this.getChange(input.workspaceId, input.id);
    if (existing) return existing;
    const applyAll = this.getSettings(input.workspaceId).autoApplyAll;
    const definition = this.requireDefinition(input.workspaceId, input.definitionId);
    if (input.source === 'ai' && definition.updatePolicy === 'manual' && !applyAll) throw new Error('Resource is manual-only.');
    const state = this.listEntityResources(input.workspaceId, input.entityId)
      .find(item => item.definitionId === input.definitionId);
    if (!state) throw new Error('Resource does not apply to this entity.');
    const maximumDelta = Number.isFinite(input.maximumDelta) ? Number(input.maximumDelta) : 0;
    if (input.source === 'ai' && maximumDelta && !definition.aiChangesMaximum) throw new Error('The AI cannot change this maximum.');
    const hasDelta = Number.isFinite(input.delta);
    if (!hasDelta && !Number.isFinite(input.value)) throw new Error('Resource value must be finite.');
    const maximum = Math.max(definition.minimum, state.maximum + maximumDelta);
    const nextValue = settleValue(hasDelta ? state.current + Number(input.delta) : Number(input.value), definition, maximum);
    const delta = hasDelta ? roundToDecimals(Number(input.delta), definition.decimals) : roundToDecimals(nextValue - state.current, definition.decimals);
    // A lasting change to a maximum always waits for review, whatever the resource's policy.
    const status = input.source === 'ai' && !applyAll && (maximumDelta || definition.updatePolicy !== 'automatic') ? 'pending' : 'applied';
    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO roleplay_resource_changes (
          workspace_id, change_id, definition_id, entity_id, previous_value, next_value,
          delta, maximum_delta, reason, status, source, provenance_id, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(input.workspaceId, input.id, input.definitionId, input.entityId, state.current,
        nextValue, delta, maximumDelta,
        String(input.reason || '').trim().slice(0, 240), status, input.source,
        input.provenanceId ?? null, Date.now(), status === 'applied' ? Date.now() : null);
      if (status === 'applied') this.applyToEntity(input.workspaceId, state, input.entityId, nextValue, maximumDelta);
    })();
    return this.getChange(input.workspaceId, input.id)!;
  }

  // A pending change is an amount, applied to the value as it is when approved: the value may
  // have moved since, and writing the stored result back would undo whatever moved it.
  resolveChange(workspaceId: string, changeId: string, decision: 'approved' | 'rejected') {
    const change = this.getChange(workspaceId, changeId);
    if (!change) throw new Error('Roleplay change was not found.');
    if (change.status !== 'pending') return change;
    this.db.transaction(() => {
      if (decision === 'approved') {
        const definition = this.requireDefinition(workspaceId, change.definitionId);
        const state = this.listEntityResources(workspaceId, change.entityId)
          .find(item => item.definitionId === change.definitionId);
        if (!state) throw new Error('Resource no longer applies to this entity.');
        const maximum = Math.max(definition.minimum, state.maximum + change.maximumDelta);
        const delta = change.delta ?? change.nextValue - change.previousValue;
        const nextValue = settleValue(state.current + delta, definition, maximum);
        this.applyToEntity(workspaceId, state, change.entityId, nextValue, change.maximumDelta);
        this.db.prepare(`
          UPDATE roleplay_resource_changes SET previous_value = ?, next_value = ?
          WHERE workspace_id = ? AND change_id = ?
        `).run(state.current, nextValue, workspaceId, changeId);
      }
      this.db.prepare(`
        UPDATE roleplay_resource_changes SET status = ?, resolved_at = ?
        WHERE workspace_id = ? AND change_id = ?
      `).run(decision === 'approved' ? 'applied' : 'rejected', Date.now(), workspaceId, changeId);
    })();
    return this.getChange(workspaceId, changeId)!;
  }

  /**
   * Story time moves resources that recover or drain. It reaches the given people and anyone
   * already holding a value of their own, so a world of untouched NPCs stays untouched. What is too
   * small to show is banked on the value and joins the next turn's, so a slow drain still lands.
   */
  applyElapsedTime(workspaceId: string, provenanceId: string, minutes: number, entityIds: string[]): RoleplayResourceChange[] {
    if (!(minutes > 0)) return [];
    const definitions = this.listDefinitions(workspaceId).filter(item => item.enabled && item.timeRate > 0);
    if (!definitions.length) return [];
    const hoursPerDay = this.hoursPerDay(workspaceId);
    const changes: RoleplayResourceChange[] = [];
    for (const definition of definitions) {
      const perMinute = definition.timeRate / (definition.timePeriod === 'day' ? hoursPerDay * 60 : 60);
      const sign = definition.timeDirection === 'drains' ? -1 : 1;
      const amount = sign * perMinute * minutes;
      const step = 10 ** -definition.decimals;
      const holders = new Set([
        ...entityIds,
        ...(this.db.prepare(`
          SELECT target_id FROM roleplay_resource_values
          WHERE workspace_id = ? AND definition_id = ? AND target_type = 'entity'
        `).all(workspaceId, definition.id) as Array<{ target_id: string }>).map(row => row.target_id)
      ].filter(Boolean));
      for (const entityId of holders) {
        let state: EntityResourceState | undefined;
        try {
          state = this.listEntityResources(workspaceId, entityId).find(item => item.definitionId === definition.id);
        } catch {
          continue;
        }
        if (!state) continue;
        const stored = this.getValue(workspaceId, definition.id, 'entity', entityId);
        // A turn analysed again must not bank its time twice.
        if (stored?.time_origin_id === provenanceId) continue;
        const banked = Number(stored?.time_remainder ?? 0);
        // At the end it moves toward, nothing moves and nothing is banked: a full battery saves no charge.
        const atEnd = sign < 0 ? state.current <= definition.minimum : state.current >= state.maximum;
        if (atEnd) {
          if (banked) this.writeEntityValue(workspaceId, definition.id, entityId, { remainder: 0, timeOriginId: provenanceId });
          continue;
        }
        const total = banked + amount;
        const visible = roundToDecimals(Math.trunc(roundToDecimals(total / step, 6)) * step, definition.decimals);
        this.db.transaction(() => {
          let remainder = roundToDecimals(total - visible, 6);
          if (visible) {
            const change = this.proposeChange({
              id: `${provenanceId}:time:${definition.id}:${entityId}`,
              workspaceId, definitionId: definition.id, entityId, delta: visible,
              reason: describeElapsedMinutes(minutes, hoursPerDay),
              source: 'time', provenanceId
            });
            changes.push(change);
            if (change.nextValue <= definition.minimum || change.nextValue >= state.maximum) remainder = 0;
          }
          this.writeEntityValue(workspaceId, definition.id, entityId, { remainder, timeOriginId: provenanceId });
        })();
      }
    }
    return changes;
  }

  /**
   * Sleep and rest give back what each resource says per hour, only for who actually slept or rested.
   * The amount is rounded down to what the resource shows; a turn analysed again adds nothing.
   */
  applyRest(workspaceId: string, provenanceId: string, rest: { sleepMinutes: number; restMinutes: number; entityIds: string[] }): RoleplayResourceChange[] {
    const sleepMinutes = Math.max(0, Number(rest.sleepMinutes) || 0);
    const restMinutes = Math.max(0, Number(rest.restMinutes) || 0);
    if (!(sleepMinutes + restMinutes > 0) || !rest.entityIds.length) return [];
    const definitions = this.listDefinitions(workspaceId)
      .filter(item => item.enabled && (item.sleepRate > 0 || item.restRate > 0));
    if (!definitions.length) return [];
    const hoursPerDay = this.hoursPerDay(workspaceId);
    const reason = describeRest(sleepMinutes, restMinutes, hoursPerDay);
    const changes: RoleplayResourceChange[] = [];
    for (const definition of definitions) {
      const amount = (definition.sleepRate * sleepMinutes + definition.restRate * restMinutes) / 60;
      const step = 10 ** -definition.decimals;
      const visible = roundToDecimals(Math.trunc(roundToDecimals(amount / step, 6)) * step, definition.decimals);
      if (!visible) continue;
      for (const entityId of new Set(rest.entityIds.filter(Boolean))) {
        let state: EntityResourceState | undefined;
        try {
          state = this.listEntityResources(workspaceId, entityId).find(item => item.definitionId === definition.id);
        } catch {
          continue;
        }
        if (!state || state.current >= state.maximum) continue;
        changes.push(this.proposeChange({
          id: `${provenanceId}:rest:${definition.id}:${entityId}`,
          workspaceId, definitionId: definition.id, entityId, delta: visible,
          reason, source: 'time', provenanceId
        }));
      }
    }
    return changes;
  }

  listChanges(workspaceId: string, entityId?: string) {
    const sql = `SELECT * FROM roleplay_resource_changes WHERE workspace_id = ?${entityId ? ' AND entity_id = ?' : ''} ORDER BY created_at, change_id`;
    return (this.db.prepare(sql).all(...(entityId ? [workspaceId, entityId] : [workspaceId])) as Record<string, unknown>[])
      .map(hydrateChange);
  }

  listSceneChanges(workspaceId: string): RoleplaySceneChange[] {
    return (this.db.prepare(`
      SELECT * FROM roleplay_scene_changes WHERE workspace_id = ? ORDER BY created_at, change_id
    `).all(workspaceId) as Array<Record<string, unknown>>).map(hydrateSceneChange);
  }

  listInventoryChanges(workspaceId: string): RoleplayInventoryChange[] {
    return (this.db.prepare(`
      SELECT * FROM roleplay_inventory_changes WHERE workspace_id = ? ORDER BY created_at, change_id
    `).all(workspaceId) as Array<Record<string, unknown>>).map(hydrateInventoryChange);
  }

  listInventory(workspaceId: string, entityId: string): RoleplayInventoryItem[] {
    this.validateReference(workspaceId, entityId, ['Characters', 'Creatures']);
    const rows = this.db.prepare(`
      SELECT items.id AS itemId, items.canonicalName AS name, items.data,
        links.metadata_json AS metadataJson,
        CASE WHEN equipment.item_id IS NULL THEN 0 ELSE 1 END AS equipped
      FROM entity_links AS links
      JOIN entities AS items
        ON items.id = links.fromId AND items.workspaceId = links.workspaceId
      LEFT JOIN roleplay_equipment AS equipment
        ON equipment.workspace_id = links.workspaceId
        AND equipment.entity_id = links.toId AND equipment.item_id = links.fromId
      WHERE links.workspaceId = ? AND links.toId = ?
        AND links.relType IN ('owned_by', 'carried_by')
        AND items.type = 'Items' AND items.status != 'proposed'
      ORDER BY equipped DESC, items.canonicalName COLLATE NOCASE
    `).all(workspaceId, entityId) as Array<Record<string, unknown>>;
    const inventory = new Map<string, RoleplayInventoryItem>();
    rows.forEach(row => {
      const data = parseObject(row.data);
      const nature = data.itemNature === 'unique' ? 'unique' : 'type';
      const metadata = parseObject(row.metadataJson);
      const item: RoleplayInventoryItem = {
        itemId: String(row.itemId),
        name: String(row.name),
        nature,
        quantity: nature === 'unique' ? 1 : Math.max(1, Math.round(Number(metadata.quantity) || 1)),
        equipped: Number(row.equipped) === 1,
        data
      };
      const existing = inventory.get(item.itemId);
      if (!existing) {
        inventory.set(item.itemId, item);
      } else if (item.nature === 'type') {
        existing.quantity += item.quantity;
        existing.equipped ||= item.equipped;
      }
    });
    return [...inventory.values()];
  }

  setEquipped(workspaceId: string, entityId: string, itemId: string, equipped: boolean): RoleplayInventoryItem[] {
    if (!this.listInventory(workspaceId, entityId).some(item => item.itemId === itemId)) {
      throw new Error('Only carried items can be equipped.');
    }
    if (equipped) {
      this.db.prepare(`
        INSERT INTO roleplay_equipment (workspace_id, entity_id, item_id, equipped_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(workspace_id, entity_id, item_id)
        DO UPDATE SET equipped_at = excluded.equipped_at
      `).run(workspaceId, entityId, itemId, Date.now());
    } else {
      this.db.prepare(`
        DELETE FROM roleplay_equipment
        WHERE workspace_id = ? AND entity_id = ? AND item_id = ?
      `).run(workspaceId, entityId, itemId);
    }
    return this.listInventory(workspaceId, entityId);
  }

  setLocationBackground(workspaceId: string, locationId: string, imagePath: string | null): RoleplayLocationBackground {
    this.validateReference(workspaceId, locationId, ['Locations']);
    if (imagePath) {
      this.db.prepare(`
        INSERT INTO roleplay_location_backgrounds (workspace_id, location_id, image_path, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(workspace_id, location_id)
        DO UPDATE SET image_path = excluded.image_path, updated_at = excluded.updated_at
      `).run(workspaceId, locationId, imagePath, Date.now());
    } else {
      this.db.prepare('DELETE FROM roleplay_location_backgrounds WHERE workspace_id = ? AND location_id = ?')
        .run(workspaceId, locationId);
    }
    return this.getLocationBackground(workspaceId, locationId);
  }

  getLocationBackground(workspaceId: string, locationId: string): RoleplayLocationBackground {
    this.validateReference(workspaceId, locationId, ['Locations']);
    const visited = new Set<string>();
    let current: string | null = locationId;
    while (current && !visited.has(current)) {
      visited.add(current);
      const background = this.db.prepare(`
        SELECT image_path FROM roleplay_location_backgrounds
        WHERE workspace_id = ? AND location_id = ?
      `).get(workspaceId, current) as { image_path: string } | undefined;
      if (background?.image_path) {
        return {
          locationId,
          imagePath: background.image_path,
          sourceLocationId: current,
          inherited: current !== locationId
        };
      }
      const parent = this.db.prepare(`
        SELECT links.toId AS id
        FROM entity_links AS links
        JOIN entities AS target ON target.id = links.toId AND target.workspaceId = links.workspaceId
        WHERE links.workspaceId = ? AND links.fromId = ? AND links.relType = 'inside'
          AND target.type = 'Locations' AND target.status != 'proposed'
        ORDER BY links.createdAt DESC LIMIT 1
      `).get(workspaceId, current) as { id: string } | undefined;
      current = parent?.id ?? null;
    }
    return { locationId, imagePath: null, sourceLocationId: null, inherited: false };
  }

  proposeInventoryChange(input: {
    id: string; workspaceId: string; patch: RoleplayInventoryPatch;
    source: 'manual' | 'ai'; provenanceId?: string;
  }): RoleplayInventoryChange {
    const existing = this.getInventoryChange(input.workspaceId, input.id);
    if (existing) return existing;
    const patch = this.normalizeInventoryPatch(input.workspaceId, input.patch);
    this.validateInventoryPatch(input.workspaceId, patch);
    const settings = this.getSettings(input.workspaceId);
    const policy = settings.defaultUpdatePolicy;
    if (input.source === 'ai' && policy === 'manual' && !settings.autoApplyAll) throw new Error('Inventory updates are manual-only.');
    const status = input.source === 'manual' || policy === 'automatic' || settings.autoApplyAll ? 'applied' : 'pending';
    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO roleplay_inventory_changes (
          workspace_id, change_id, payload_json, status, source, provenance_id, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(input.workspaceId, input.id, JSON.stringify(patch), status, input.source,
        input.provenanceId ?? null, Date.now(), status === 'applied' ? Date.now() : null);
      if (status === 'applied') this.applyInventoryPatch(input.workspaceId, patch);
    })();
    return this.getInventoryChange(input.workspaceId, input.id)!;
  }

  resolveInventoryChange(workspaceId: string, changeId: string, decision: 'approved' | 'rejected'): RoleplayInventoryChange {
    const change = this.getInventoryChange(workspaceId, changeId);
    if (!change) throw new Error('Roleplay inventory change was not found.');
    if (change.status !== 'pending') return change;
    this.db.transaction(() => {
      if (decision === 'approved') this.applyInventoryPatch(workspaceId, change.patch);
      this.db.prepare(`
        UPDATE roleplay_inventory_changes SET status = ?, resolved_at = ?
        WHERE workspace_id = ? AND change_id = ?
      `).run(decision === 'approved' ? 'applied' : 'rejected', Date.now(), workspaceId, changeId);
    })();
    return this.getInventoryChange(workspaceId, changeId)!;
  }

  proposeSceneChange(input: {
    id: string; workspaceId: string; patch: RoleplayScenePatch;
    source: 'manual' | 'ai'; provenanceId?: string; onDropped?: (ids: string[]) => void;
  }): RoleplaySceneChange {
    const existing = this.getSceneChange(input.workspaceId, input.id);
    if (existing) return existing;
    const settings = this.getSettings(input.workspaceId);
    const policy = settings.defaultUpdatePolicy;
    if (input.source === 'ai' && policy === 'manual' && !settings.autoApplyAll) throw new Error('Scene updates are manual-only.');
    if (input.source === 'ai') input = { ...input, patch: this.dropUnresolvedSceneIds(input.workspaceId, input.patch, input.onDropped) };
    const status = input.source === 'manual' || policy === 'automatic' || settings.autoApplyAll ? 'applied' : 'pending';
    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO roleplay_scene_changes (
          workspace_id, change_id, payload_json, status, source, provenance_id, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(input.workspaceId, input.id, JSON.stringify(input.patch), status, input.source,
        input.provenanceId ?? null, Date.now(), status === 'applied' ? Date.now() : null);
      if (status === 'applied') this.saveScene(input.workspaceId, input.patch, { keepCast: input.source === 'manual' });
    })();
    return this.getSceneChange(input.workspaceId, input.id)!;
  }

  /**
   * A character the turn introduced without a name has no entity until approval, so its scene place
   * was never written. It is placed now, unless a later turn has moved the story on.
   */
  placeApprovedEntity(workspaceId: string, input: { entityId: string | null; presence?: string; provenanceId: string }): boolean {
    const field = ({ participant: 'participantIds', observer: 'possibleObserverIds', nearby: 'nearbyIds' } as const)[input.presence as 'participant' | 'observer' | 'nearby'];
    if (!field || !input.entityId || !this.referenceResolves(workspaceId, input.entityId, ['Characters', 'Creatures'])) return false;
    const entity = this.db.prepare('SELECT data FROM entities WHERE workspaceId = ? AND id = ?').get(workspaceId, input.entityId) as { data: string } | undefined;
    if (parseObject(entity?.data).scope === 'group') return false;
    const latest = this.db.prepare(`
      SELECT origin_id FROM roleplay_message_frames WHERE workspace_id = ? ORDER BY created_at DESC, origin_id DESC LIMIT 1
    `).get(workspaceId) as { origin_id: string } | undefined;
    if (latest && latest.origin_id !== input.provenanceId) return false;
    const scene = this.getScene(workspaceId);
    if (!scene) return false;
    const lists = ['participantIds', 'possibleObserverIds', 'nearbyIds'] as const;
    if (lists.some(key => (scene[key] ?? []).includes(input.entityId!))) return false;
    this.saveScene(workspaceId, { [field]: [...(scene[field] ?? []), input.entityId] }, { keepCast: true });
    return true;
  }

  resolveSceneChange(workspaceId: string, changeId: string, decision: 'approved' | 'rejected'): RoleplaySceneChange {
    const change = this.getSceneChange(workspaceId, changeId);
    if (!change) throw new Error('Roleplay scene change was not found.');
    if (change.status !== 'pending') return change;
    this.db.transaction(() => {
      if (decision === 'approved') this.saveScene(workspaceId, change.patch);
      this.db.prepare(`
        UPDATE roleplay_scene_changes SET status = ?, resolved_at = ?
        WHERE workspace_id = ? AND change_id = ?
      `).run(decision === 'approved' ? 'applied' : 'rejected', Date.now(), workspaceId, changeId);
    })();
    return this.getSceneChange(workspaceId, changeId)!;
  }

  processAiResponse(workspaceId: string, provenanceId: string, content: string) {
    const pattern = /<!--\s*KALLAMO_ROLEPLAY_CHANGES\s+([\s\S]*?)\s*-->/g;
    const proposals: Array<{ entityId: string; resourceKey: string; value: number }> = [];
    const scenePatches: RoleplayScenePatch[] = [];
    const cleanContent = content.replace(pattern, (_match, json: string) => {
      try {
        const parsed = JSON.parse(json) as unknown;
        if (Array.isArray(parsed)) proposals.push(...parsed.filter(isAiProposal));
      } catch { /* Invalid model metadata is ignored without affecting the narrative response. */ }
      return '';
    }).trim();
    const scenePattern = /<!--\s*KALLAMO_ROLEPLAY_SCENE\s+([\s\S]*?)\s*-->/g;
    const narrativeContent = cleanContent.replace(scenePattern, (_match, json: string) => {
      try {
        const parsed = JSON.parse(json) as unknown;
        if (isScenePatch(parsed)) scenePatches.push(parsed);
      } catch { /* Invalid model metadata is ignored without affecting the narrative response. */ }
      return '';
    }).trim();
    const definitions = new Map(this.listDefinitions(workspaceId).map(item => [item.key, item]));
    const changes = proposals.flatMap((proposal, index) => {
      const definition = definitions.get(proposal.resourceKey);
      if (!definition || definition.updatePolicy === 'manual') return [];
      try {
        return [this.proposeChange({
          id: `${provenanceId}:${index}:${definition.id}:${proposal.entityId}`,
          workspaceId, definitionId: definition.id, entityId: proposal.entityId,
          value: proposal.value, source: 'ai', provenanceId
        })];
      } catch { return []; }
    });
    const sceneChanges = scenePatches.flatMap((patch, index) => {
      try {
        return [this.proposeSceneChange({
          id: `${provenanceId}:scene:${index}`,
          workspaceId,
          patch,
          source: 'ai',
          provenanceId
        })];
      } catch { return []; }
    });
    return { content: narrativeContent, changes, sceneChanges };
  }

  private getSceneChange(workspaceId: string, changeId: string): RoleplaySceneChange | undefined {
    const row = this.db.prepare(`
      SELECT * FROM roleplay_scene_changes WHERE workspace_id = ? AND change_id = ?
    `).get(workspaceId, changeId) as Record<string, unknown> | undefined;
    return row ? hydrateSceneChange(row) : undefined;
  }

  private getInventoryChange(workspaceId: string, changeId: string): RoleplayInventoryChange | undefined {
    const row = this.db.prepare(`
      SELECT * FROM roleplay_inventory_changes WHERE workspace_id = ? AND change_id = ?
    `).get(workspaceId, changeId) as Record<string, unknown> | undefined;
    return row ? hydrateInventoryChange(row) : undefined;
  }

  private normalizeInventoryPatch(workspaceId: string, patch: RoleplayInventoryPatch): RoleplayInventoryPatch {
    const normalized: RoleplayInventoryPatch = { ...patch };
    const equippedValue: unknown = normalized.equipped;
    if (typeof equippedValue === 'string') {
      const value = equippedValue.trim().toLowerCase();
      if (value === 'true' || value === 'false') normalized.equipped = value === 'true';
      else delete normalized.equipped;
    } else if (equippedValue !== undefined) {
      normalized.equipped = Boolean(equippedValue);
    }
    if (normalized.quantity !== undefined) normalized.quantity = Math.round(Number(normalized.quantity));
    if (normalized.fromHolderId && normalized.equipped === undefined) {
      const equipment = this.db.prepare(`
        SELECT 1 FROM roleplay_equipment
        WHERE workspace_id = ? AND entity_id = ? AND item_id = ?
        LIMIT 1
      `).get(workspaceId, normalized.fromHolderId, normalized.itemId);
      if (equipment) normalized.equipped = false;
    }
    return normalized;
  }

  private validateInventoryPatch(workspaceId: string, patch: RoleplayInventoryPatch): void {
    const item = this.requireEntityData(workspaceId, patch.itemId);
    if (item.type !== 'Items') throw new Error('Inventory changes require an item.');
    if (patch.fromHolderId) this.validateReference(workspaceId, patch.fromHolderId, ['Characters', 'Creatures']);
    if (patch.toHolderId) this.validateReference(workspaceId, patch.toHolderId, ['Characters', 'Creatures']);
    if (patch.holderId) this.validateReference(workspaceId, patch.holderId, ['Characters', 'Creatures']);
    if (patch.fromLocationId) this.validateReference(workspaceId, patch.fromLocationId, ['Locations']);
    if (patch.locationId) this.validateReference(workspaceId, patch.locationId, ['Locations']);
    const isUnique = item.data.itemNature === 'unique';
    if (isUnique && patch.toHolderId && patch.locationId) throw new Error('A unique item cannot be in an inventory and a location at once.');
    const equipmentOnly = Boolean(patch.holderId) && patch.equipped !== undefined
      && !patch.fromHolderId && !patch.fromLocationId && !patch.toHolderId && !patch.locationId;
    if (!isUnique && !equipmentOnly && (!Number.isInteger(patch.quantity) || Number(patch.quantity) < 1)) {
      throw new Error('Item type inventory changes require a positive quantity.');
    }
    if (patch.equipped !== undefined && !patch.holderId && !patch.toHolderId && !patch.fromHolderId) {
      throw new Error('Equipment changes require an inventory holder.');
    }
  }

  private applyInventoryPatch(workspaceId: string, patch: RoleplayInventoryPatch): void {
    const item = this.requireEntityData(workspaceId, patch.itemId);
    const isUnique = item.data.itemNature === 'unique';
    if (patch.holderId && patch.equipped !== undefined
      && !patch.fromHolderId && !patch.fromLocationId && !patch.toHolderId && !patch.locationId) {
      this.setEquipped(workspaceId, patch.holderId, patch.itemId, patch.equipped);
      return;
    }
    if (isUnique) {
      this.db.prepare("DELETE FROM entity_links WHERE workspaceId = ? AND fromId = ? AND relType IN ('owned_by', 'carried_by', 'located_in')")
        .run(workspaceId, patch.itemId);
      const targetId = patch.toHolderId || patch.locationId;
      if (!targetId) {
        this.db.prepare('DELETE FROM roleplay_equipment WHERE workspace_id = ? AND item_id = ?')
          .run(workspaceId, patch.itemId);
        return;
      }
      this.db.prepare(`
        INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, label, metadata_json, createdAt)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
      `).run(randomUUID(), workspaceId, patch.itemId, patch.toHolderId ? 'owned_by' : 'located_in', targetId, JSON.stringify({ quantity: 1 }), Date.now());
      this.db.prepare('DELETE FROM roleplay_equipment WHERE workspace_id = ? AND item_id = ?')
        .run(workspaceId, patch.itemId);
      if (patch.toHolderId && patch.equipped) this.setEquipped(workspaceId, patch.toHolderId, patch.itemId, true);
      return;
    }
    const quantity = Number(patch.quantity);
    if (patch.fromHolderId) this.adjustCarriedQuantity(workspaceId, patch.itemId, patch.fromHolderId, -quantity);
    if (patch.fromLocationId) this.adjustLocationQuantity(workspaceId, patch.itemId, patch.fromLocationId, -quantity);
    if (patch.toHolderId) this.adjustCarriedQuantity(workspaceId, patch.itemId, patch.toHolderId, quantity);
    if (patch.locationId) this.adjustLocationQuantity(workspaceId, patch.itemId, patch.locationId, quantity);
    if (patch.fromHolderId) {
      this.db.prepare(`
        DELETE FROM roleplay_equipment
        WHERE workspace_id = ? AND entity_id = ? AND item_id = ?
      `).run(workspaceId, patch.fromHolderId, patch.itemId);
    }
    if (patch.toHolderId && patch.equipped === true) this.setEquipped(workspaceId, patch.toHolderId, patch.itemId, true);
  }

  private adjustLocationQuantity(workspaceId: string, itemId: string, locationId: string, delta: number): void {
    const row = this.db.prepare(`
      SELECT quantity FROM roleplay_location_inventory
      WHERE workspace_id = ? AND location_id = ? AND item_id = ?
    `).get(workspaceId, locationId, itemId) as { quantity: number } | undefined;
    const next = Number(row?.quantity ?? 0) + delta;
    if (next < 0) throw new Error('Location inventory quantity cannot become negative.');
    if (next === 0) {
      this.db.prepare(`
        DELETE FROM roleplay_location_inventory
        WHERE workspace_id = ? AND location_id = ? AND item_id = ?
      `).run(workspaceId, locationId, itemId);
    } else {
      this.db.prepare(`
        INSERT INTO roleplay_location_inventory (workspace_id, location_id, item_id, quantity, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id, location_id, item_id)
        DO UPDATE SET quantity = excluded.quantity, updated_at = excluded.updated_at
      `).run(workspaceId, locationId, itemId, next, Date.now());
    }
  }

  private adjustCarriedQuantity(workspaceId: string, itemId: string, holderId: string, delta: number): void {
    const row = this.db.prepare(`
      SELECT id, metadata_json AS metadataJson FROM entity_links
      WHERE workspaceId = ? AND fromId = ? AND relType IN ('carried_by', 'owned_by') AND toId = ?
      ORDER BY CASE relType WHEN 'carried_by' THEN 0 ELSE 1 END
      LIMIT 1
    `).get(workspaceId, itemId, holderId) as { id: string; metadataJson: string | null } | undefined;
    const current = row ? Number((JSON.parse(row.metadataJson || '{}') as { quantity?: number }).quantity ?? 1) : 0;
    const next = current + delta;
    if (next < 0) throw new Error('Inventory quantity cannot become negative.');
    if (row && next === 0) {
      this.db.prepare('DELETE FROM entity_links WHERE id = ?').run(row.id);
      this.db.prepare(`
        DELETE FROM roleplay_equipment
        WHERE workspace_id = ? AND entity_id = ? AND item_id = ?
      `).run(workspaceId, holderId, itemId);
    }
    else if (row) this.db.prepare('UPDATE entity_links SET metadata_json = ? WHERE id = ?').run(JSON.stringify({ quantity: next }), row.id);
    else if (next > 0) this.db.prepare(`
      INSERT INTO entity_links (id, workspaceId, fromId, relType, toId, label, metadata_json, createdAt)
      VALUES (?, ?, ?, 'carried_by', ?, NULL, ?, ?)
    `).run(randomUUID(), workspaceId, itemId, holderId, JSON.stringify({ quantity: next }), Date.now());
  }

  private hoursPerDay(workspaceId: string): number {
    const hasCalendars = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'worldbuild_calendars'").get();
    const row = hasCalendars
      ? this.db.prepare('SELECT definition_json FROM worldbuild_calendars WHERE workspace_id = ?').get(workspaceId) as { definition_json: string } | undefined
      : undefined;
    const hours = Number(parseObject(row?.definition_json).hoursPerDay);
    return Number.isFinite(hours) && hours > 0 ? hours : 24;
  }

  private nextSceneSequence(workspaceId: string): number {
    const row = this.db.prepare(`
      SELECT COALESCE(MAX(narrative_sequence), -1) + 1 AS sequence
      FROM narrative_scenes WHERE workspace_id = ?
    `).get(workspaceId) as { sequence: number };
    return row.sequence;
  }

  private getChange(workspaceId: string, changeId: string) {
    const row = this.db.prepare('SELECT * FROM roleplay_resource_changes WHERE workspace_id = ? AND change_id = ?')
      .get(workspaceId, changeId) as Record<string, unknown> | undefined;
    return row ? hydrateChange(row) : undefined;
  }

  private requireDefinition(workspaceId: string, definitionId: string): RoleplayResourceDefinition {
    const row = this.db.prepare(`
      SELECT * FROM roleplay_resource_definitions WHERE workspace_id = ? AND definition_id = ?
    `).get(workspaceId, definitionId) as DefinitionRow | undefined;
    if (!row) throw new Error('Roleplay resource was not found.');
    return hydrateDefinition(row);
  }

  private getValue(workspaceId: string, definitionId: string, targetType: RoleplayTargetType, targetId: string) {
    return this.db.prepare(`
      SELECT target_id, current_value, adjustment, base_value, growth_value, time_remainder, time_origin_id
      FROM roleplay_resource_values
      WHERE workspace_id = ? AND definition_id = ? AND target_type = ? AND target_id = ?
    `).get(workspaceId, definitionId, targetType, targetId) as ValueRow | undefined;
  }

  // An untouched value stays empty, so a character no one has hurt stays full as their maximum grows.
  private applyToEntity(workspaceId: string, state: EntityResourceState, entityId: string, nextValue: number, maximumDelta: number): void {
    const stored = this.getValue(workspaceId, state.definitionId, 'entity', entityId);
    const untouched = (stored?.current_value ?? null) === null && nextValue === state.current;
    this.writeEntityValue(workspaceId, state.definitionId, entityId, {
      current: untouched ? null : nextValue,
      adjustment: state.parts.adjustment + maximumDelta
    });
  }

  private writeEntityValue(
    workspaceId: string,
    definitionId: string,
    entityId: string,
    patch: { current?: number | null; adjustment?: number; remainder?: number; timeOriginId?: string }
  ): void {
    const stored = this.getValue(workspaceId, definitionId, 'entity', entityId);
    this.db.prepare(`
      INSERT INTO roleplay_resource_values (
        workspace_id, definition_id, target_type, target_id,
        current_value, adjustment, base_value, growth_value, time_remainder, time_origin_id, version, updated_at
      ) VALUES (?, ?, 'entity', ?, ?, ?, NULL, NULL, ?, ?, 1, ?)
      ON CONFLICT(workspace_id, definition_id, target_type, target_id) DO UPDATE SET
        current_value = excluded.current_value, adjustment = excluded.adjustment,
        time_remainder = excluded.time_remainder, time_origin_id = excluded.time_origin_id,
        version = roleplay_resource_values.version + 1, updated_at = excluded.updated_at
    `).run(workspaceId, definitionId, entityId,
      patch.current === undefined ? stored?.current_value ?? null : patch.current,
      patch.adjustment === undefined ? Number(stored?.adjustment ?? 0) : Math.round(patch.adjustment * 100) / 100,
      patch.remainder === undefined ? Number(stored?.time_remainder ?? 0) : patch.remainder,
      patch.timeOriginId === undefined ? stored?.time_origin_id ?? null : patch.timeOriginId,
      Date.now());
  }

  /** Stored values with more decimals than the resource keeps are rounded to them. */
  private roundStoredCurrents(workspaceId: string, definitionId: string): void {
    const { decimals } = this.requireDefinition(workspaceId, definitionId);
    const factor = 10 ** decimals;
    this.db.prepare(`
      UPDATE roleplay_resource_values SET current_value = ROUND(current_value * ?) / ?
      WHERE workspace_id = ? AND definition_id = ? AND target_type = 'entity'
        AND current_value IS NOT NULL AND current_value != ROUND(current_value * ?) / ?
    `).run(factor, factor, workspaceId, definitionId, factor, factor);
  }

  /** Stored values above a maximum that has since dropped are brought down to it. */
  private clampStoredCurrents(workspaceId: string, definitionId: string): void {
    const rows = this.db.prepare(`
      SELECT target_id FROM roleplay_resource_values
      WHERE workspace_id = ? AND definition_id = ? AND target_type = 'entity' AND current_value IS NOT NULL
    `).all(workspaceId, definitionId) as Array<{ target_id: string }>;
    for (const { target_id: entityId } of rows) {
      let state: EntityResourceState | undefined;
      try {
        state = this.listEntityResources(workspaceId, entityId).find(item => item.definitionId === definitionId);
      } catch {
        continue;
      }
      const stored = this.getValue(workspaceId, definitionId, 'entity', entityId)?.current_value ?? null;
      if (state && stored !== null && stored > state.maximum) this.writeEntityValue(workspaceId, definitionId, entityId, { current: state.maximum });
    }
  }

  // A character's race and a specific being's species are the same link; the target's type tells them apart.
  private groupOf(workspaceId: string, entityId: string): Group | null {
    const row = this.db.prepare(`
      SELECT groups.id, groups.type, groups.canonicalName AS name FROM entity_links AS links
      JOIN entities AS groups ON groups.id = links.toId AND groups.workspaceId = links.workspaceId
      WHERE links.workspaceId = ? AND links.fromId = ? AND links.relType = 'is_race' AND groups.status != 'proposed'
      LIMIT 1
    `).get(workspaceId, entityId) as { id: string; type: string; name: string } | undefined;
    return row ? { id: row.id, type: row.type === 'Races' ? 'race' : 'species', name: row.name } : null;
  }

  // Growth counts only while Progression uses levels; otherwise everyone is at level 1.
  private levelOf(workspaceId: string, entityId: string): number {
    if (!this.hasTable('roleplay_progression_settings') || !this.hasTable('roleplay_progress_values')) return 1;
    const settings = this.db.prepare('SELECT mode FROM roleplay_progression_settings WHERE workspace_id = ?').get(workspaceId) as { mode: string } | undefined;
    if (settings?.mode !== 'levels') return 1;
    const row = this.db.prepare(`
      SELECT value FROM roleplay_progress_values
      WHERE workspace_id = ? AND target_type = 'entity' AND target_id = ? AND trait_id = ?
    `).get(workspaceId, entityId, LEVEL) as { value: number } | undefined;
    return Math.max(1, Math.round(Number(row?.value ?? 1)));
  }

  private hasTable(name: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  }

  private validateTarget(workspaceId: string, targetType: RoleplayTargetType, targetId: string): void {
    const types = targetType === 'race' ? ['Races'] : targetType === 'species' ? ['Creatures'] : undefined;
    this.validateReference(workspaceId, targetId, types);
  }

  private referenceResolves(workspaceId: string, id: string | null, types?: string[]): boolean {
    try {
      this.validateReference(workspaceId, id, types);
      return true;
    } catch {
      return false;
    }
  }

  // A list that loses every id is left out, not emptied: an empty list clears that part of the scene.
  private dropUnresolvedSceneIds(workspaceId: string, patch: RoleplayScenePatch, onDropped?: (ids: string[]) => void): RoleplayScenePatch {
    const next: RoleplayScenePatch = {};
    const dropped: string[] = [];
    if (patch.locationId !== undefined) {
      if (this.referenceResolves(workspaceId, patch.locationId, ['Locations'])) next.locationId = patch.locationId;
      else dropped.push(String(patch.locationId));
    }
    const lists: Array<[keyof RoleplayScenePatch, string[]]> = [
      ['participantIds', ['Characters', 'Creatures']],
      ['possibleObserverIds', ['Characters', 'Creatures']],
      ['nearbyIds', ['Characters', 'Creatures']],
      ['objectIds', ['Items']]
    ];
    for (const [key, types] of lists) {
      const ids = patch[key] as string[] | undefined;
      if (ids === undefined) continue;
      const kept = ids.filter(id => this.referenceResolves(workspaceId, id, types));
      dropped.push(...ids.filter(id => !kept.includes(id)));
      if (kept.length || !ids.length) (next as Record<string, unknown>)[key] = kept;
    }
    if (dropped.length) (onDropped ?? (ids => console.warn('[Roleplay State] Dropped scene ids that name no entity:', ids.join(', '))))(dropped);
    if (!Object.keys(next).length) throw new Error('Scene change named no entity that exists.');
    return next;
  }

  private validateReference(workspaceId: string, id: string | null, types?: string[]): void {
    if (!id) return;
    const entity = this.requireEntity(workspaceId, id);
    if (types && !types.includes(entity.type)) throw new Error('Entity type is not valid for this roleplay reference.');
  }

  private requireEntity(workspaceId: string, id: string): { type: string } {
    const row = this.db.prepare(`
      SELECT type FROM entities WHERE workspaceId = ? AND id = ? AND (status != 'proposed' OR id IN (
        SELECT entity_id FROM roleplay_entity_changes
        WHERE workspace_id = entities.workspaceId AND status IN ('pending', 'conflicting') AND created_entity = 1
      ))
    `).get(workspaceId, id) as { type: string } | undefined;
    if (!row) throw new Error('Confirmed workspace entity was not found.');
    return row;
  }

  private requireEntityData(workspaceId: string, id: string): { type: string; data: Record<string, unknown> } {
    const row = this.db.prepare(`
      SELECT type, data FROM entities WHERE workspaceId = ? AND id = ? AND status != 'proposed'
    `).get(workspaceId, id) as { type: string; data: string } | undefined;
    if (!row) throw new Error('Confirmed workspace entity was not found.');
    return { type: row.type, data: JSON.parse(row.data || '{}') as Record<string, unknown> };
  }
}

function hydrateDefinition(row: DefinitionRow): RoleplayResourceDefinition {
  return {
    id: row.definition_id, workspaceId: row.workspace_id, key: row.resource_key,
    name: row.name, description: row.description, color: row.color,
    minimum: row.minimum, maximum: row.maximum, startsFull: row.starts_full !== 0,
    growthPerLevel: Number(row.growth_per_level ?? 0),
    refillOnLevelUp: Number(row.refill_on_level_up ?? 0) === 1,
    aiChangesMaximum: Number(row.ai_changes_maximum ?? 0) === 1,
    maximumRule: String(row.maximum_rule ?? ''),
    unit: row.unit, appliesTo: JSON.parse(row.applies_to_json) as string[],
    updatePolicy: row.update_policy, position: row.position, enabled: row.enabled === 1,
    scope: row.scope === 'chosen' ? 'chosen' : 'everyone',
    lowestEffect: String(row.lowest_effect ?? ''),
    timeRate: Number(row.time_rate ?? 0),
    timeDirection: row.time_direction === 'drains' ? 'drains' : 'recovers',
    timePeriod: row.time_period === 'day' ? 'day' : 'hour',
    sleepRate: Number(row.sleep_rate ?? 0),
    restRate: Number(row.rest_rate ?? 0),
    decimals: normalizeDecimals(row.decimals)
  };
}

function normalizeDecimals(value: unknown): ResourceDecimals {
  return Number(value) === 1 ? 1 : 0;
}

// Symmetric, so a drain and a recovery of the same size round to the same amount.
function roundToDecimals(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.sign(value) * Math.round(Math.abs(value) * factor) / factor;
  return rounded || 0;
}

/** A value as the resource keeps it: on its decimals, then within its range. */
function settleValue(value: number, definition: Pick<RoleplayResourceDefinition, 'minimum' | 'decimals'>, maximum: number): number {
  return clamp(roundToDecimals(clamp(value, definition.minimum, maximum), definition.decimals), definition.minimum, maximum);
}

function hydrateChange(row: Record<string, unknown>): RoleplayResourceChange {
  return {
    id: String(row.change_id), workspaceId: String(row.workspace_id),
    definitionId: String(row.definition_id), entityId: String(row.entity_id),
    previousValue: Number(row.previous_value), nextValue: Number(row.next_value),
    delta: row.delta === null || row.delta === undefined ? null : Number(row.delta),
    maximumDelta: Number(row.maximum_delta ?? 0),
    reason: String(row.reason ?? ''),
    status: String(row.status) as 'pending' | 'applied' | 'rejected',
    source: String(row.source) as RoleplayChangeSource,
    provenanceId: row.provenance_id ? String(row.provenance_id) : null,
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at)
  };
}

function hydrateSceneChange(row: Record<string, unknown>): RoleplaySceneChange {
  return {
    id: String(row.change_id),
    workspaceId: String(row.workspace_id),
    patch: JSON.parse(String(row.payload_json)) as RoleplayScenePatch,
    status: String(row.status) as RoleplaySceneChange['status'],
    source: String(row.source) as RoleplaySceneChange['source'],
    provenanceId: row.provenance_id ? String(row.provenance_id) : null,
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at)
  };
}

function hydrateInventoryChange(row: Record<string, unknown>): RoleplayInventoryChange {
  return {
    id: String(row.change_id),
    workspaceId: String(row.workspace_id),
    patch: JSON.parse(String(row.payload_json)) as RoleplayInventoryPatch,
    status: String(row.status) as RoleplayInventoryChange['status'],
    source: String(row.source) as RoleplayInventoryChange['source'],
    provenanceId: row.provenance_id ? String(row.provenance_id) : null,
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at)
  };
}

function validateDefinition(input: Pick<RoleplayResourceDefinition, 'name' | 'key' | 'color' | 'minimum' | 'maximum'> & { growthPerLevel?: number }): void {
  if (!input.name.trim() || !/^[a-z][a-z0-9_-]*$/.test(input.key)) throw new Error('Resource name and key are required.');
  if (!/^#[0-9a-f]{6}$/i.test(input.color)) throw new Error('Resource color must be a hex color.');
  if (!Number.isFinite(input.minimum) || !Number.isFinite(input.maximum) || input.maximum <= input.minimum) {
    throw new Error('Resource maximum must be greater than its minimum.');
  }
  if (input.growthPerLevel !== undefined && !Number.isFinite(Number(input.growthPerLevel))) throw new Error('Growth per level must be a number.');
}

function maximumParts(definition: RoleplayResourceDefinition, own: ValueRow | undefined, fromGroup: ValueRow | undefined, group: Group | null, level: number): ResourceMaximumParts {
  const groupBase = fromGroup?.base_value ?? null;
  const groupGrowth = fromGroup?.growth_value ?? null;
  const base = groupBase ?? definition.maximum;
  const growth = groupGrowth ?? definition.growthPerLevel;
  return {
    base,
    growth,
    level,
    levelBonus: growth * (level - 1),
    adjustment: Number(own?.adjustment ?? 0),
    groupId: group?.id ?? null,
    groupType: group?.type ?? null,
    groupName: group?.name ?? null,
    baseFromGroup: groupBase !== null,
    growthFromGroup: groupGrowth !== null
  };
}

function maximumOf(definition: RoleplayResourceDefinition, parts: ResourceMaximumParts): number {
  return Math.max(definition.minimum, parts.base + parts.levelBonus + parts.adjustment);
}

function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function finiteOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatAmount(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function normalizePolicy(value: unknown): RoleplayUpdatePolicy {
  return value === 'manual' || value === 'automatic' ? value : 'review';
}

function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) throw new Error('Resource value must be finite.');
  return Math.max(minimum, Math.min(maximum, value));
}

function isAiProposal(value: unknown): value is { entityId: string; resourceKey: string; value: number } {
  if (!value || typeof value !== 'object') return false;
  const proposal = value as Record<string, unknown>;
  return typeof proposal.entityId === 'string'
    && typeof proposal.resourceKey === 'string'
    && typeof proposal.value === 'number'
    && Number.isFinite(proposal.value);
}

function isScenePatch(value: unknown): value is RoleplayScenePatch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const patch = value as Record<string, unknown>;
  return ['locationId', 'participantIds', 'possibleObserverIds', 'nearbyIds', 'objectIds'].some(key => Object.hasOwn(patch, key))
    && ['participantIds', 'possibleObserverIds', 'nearbyIds', 'objectIds'].every(key => !Object.hasOwn(patch, key)
      || (Array.isArray(patch[key]) && (patch[key] as unknown[]).every(item => typeof item === 'string')))
    && (!Object.hasOwn(patch, 'locationId') || patch.locationId === null || typeof patch.locationId === 'string');
}

function parseObject(value: unknown): Record<string, any> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, any>;
  try {
    const parsed = JSON.parse(String(value || '{}')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, any> : {};
  } catch {
    return {};
  }
}

function describeElapsedMinutes(minutes: number, hoursPerDay: number): string {
  const day = hoursPerDay * 60;
  const days = Math.floor(minutes / day);
  const hours = Math.floor((minutes % day) / 60);
  const rest = Math.round(minutes % 60);
  const parts = [
    days ? `${days} ${days === 1 ? 'day' : 'days'}` : '',
    hours ? `${hours} ${hours === 1 ? 'hour' : 'hours'}` : '',
    !days && rest ? `${rest} ${rest === 1 ? 'minute' : 'minutes'}` : ''
  ].filter(Boolean);
  return `${parts.join(' ') || 'Time'} passed`;
}

function describeRest(sleepMinutes: number, restMinutes: number, hoursPerDay: number): string {
  const span = (minutes: number) => describeElapsedMinutes(minutes, hoursPerDay).replace(/ passed$/, '');
  return [
    sleepMinutes ? `${span(sleepMinutes)} of sleep` : '',
    restMinutes ? `${span(restMinutes)} of rest` : ''
  ].filter(Boolean).join(' and ');
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function compact(values: Array<string | null | undefined>): string[] {
  return values.filter((value): value is string => Boolean(value));
}
