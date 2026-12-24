import type Database from 'better-sqlite3';
import { RoleplaySystem } from './roleplay-system';
import { RoleplayProgression } from './roleplay-progression';
import { RoleplaySkills } from './roleplay-skills';
import { RoleplayConditions } from './roleplay-conditions';
import { NarrativeStateSystem } from './narrative-state';
import { NarrativeEntitySystem } from './narrative-entities';

export interface ApplyEverythingEntitiesStore {
  listEntities(options: { workspaceId: string }): Array<{
    id: string;
    status: string;
    data?: Record<string, unknown>;
  }>;
  mergeEntity(sourceId: string, targetId: string): unknown;
  bulkAcceptEnrichUpdates(workspaceId: string, ids: string[]): {
    accepted: number;
    fields: number;
    lore: number;
    links: number;
    chapters: number;
    skipped: number;
  };
}

export interface ApplyEverythingReport {
  applied: number;
  rejected: number;
  changes: Array<{
    kind: 'entity' | 'narrative' | 'resource' | 'progress' | 'skill' | 'condition' | 'inventory' | 'scene';
    id: string;
    status: string;
    entityId?: string | null;
  }>;
  enrichment: {
    accepted: number;
    acceptedIds: string[];
    fields: number;
    lore: number;
    links: number;
    chapters: number;
    skipped: number;
  };
  merges: Array<{ sourceId: string; targetId: string }>;
}

interface DrainOptions {
  entitiesStore: ApplyEverythingEntitiesStore;
  backlog?: boolean;
  provenanceId?: string;
  provenancePrefix?: string;
  enrichmentOnly?: boolean;
}

type ChangeKind = ApplyEverythingReport['changes'][number]['kind'];

export function emptyApplyEverythingReport(): ApplyEverythingReport {
  return {
    applied: 0,
    rejected: 0,
    changes: [],
    enrichment: { accepted: 0, acceptedIds: [], fields: 0, lore: 0, links: 0, chapters: 0, skipped: 0 },
    merges: [],
  };
}

export function drainApplyEverything(
  db: Database.Database,
  workspaceId: string,
  options: DrainOptions
): ApplyEverythingReport {
  const settings = new RoleplaySystem(db).getSettings(workspaceId);
  if (!settings.autoApplyAll) return emptyApplyEverythingReport();

  const { entitiesStore, backlog, provenanceId, provenancePrefix, enrichmentOnly } = options;
  const scopeCount = Number(Boolean(backlog)) + Number(Boolean(provenanceId)) + Number(Boolean(provenancePrefix));
  if (scopeCount !== 1) throw new Error('Choose exactly one Apply Everything drain scope.');
  if (enrichmentOnly && !backlog) throw new Error('Enrichment-only drains require the backlog scope.');

  const report = emptyApplyEverythingReport();
  const roleplay = new RoleplaySystem(db);
  const progression = new RoleplayProgression(db);
  const skills = new RoleplaySkills(db);
  const conditions = new RoleplayConditions(db);
  const narrative = new NarrativeStateSystem(db);
  const entities = new NarrativeEntitySystem(db);

  const matches = (originId: string | null | undefined): boolean => {
    if (!originId) return Boolean(backlog);
    if (backlog) return true;
    if (provenanceId) return originId === provenanceId;
    if (provenancePrefix) return originId.startsWith(provenancePrefix);
    return false;
  };
  const activeOrigin = (originId: string | null | undefined): boolean => {
    if (!originId) return true;
    const row = db.prepare('SELECT status FROM narrative_origin_lifecycle WHERE workspace_id = ? AND origin_id = ?')
      .get(workspaceId, originId) as { status: string } | undefined;
    return !row || row.status === 'active';
  };
  const pending = (table: string, sourceAi = true, statuses = ['pending']): Array<Record<string, any>> => {
    const placeholders = statuses.map(() => '?').join(', ');
    const source = sourceAi ? "AND source = 'ai'" : '';
    return (db.prepare(`SELECT * FROM ${table} WHERE workspace_id = ? AND status IN (${placeholders}) ${source} ORDER BY created_at, change_id`)
      .all(workspaceId, ...statuses) as Array<Record<string, any>>)
      .filter(row => matches(row.provenance_id) && activeOrigin(row.provenance_id));
  };
  const upsertChange = (kind: ChangeKind, id: string, status: string, entityId?: string | null) => {
    const existing = report.changes.find(change => change.kind === kind && change.id === id);
    if (existing) {
      existing.status = status;
      if (entityId !== undefined) existing.entityId = entityId;
    } else {
      report.changes.push({ kind, id, status, ...(entityId !== undefined ? { entityId } : {}) });
    }
  };
  const countResult = (kind: ChangeKind, id: string, result: any, entityId?: string | null) => {
    const status = result?.status ?? 'rejected';
    if (status === 'applied' || status === 'approved') report.applied += 1;
    else if (status === 'rejected') report.rejected += 1;
    upsertChange(kind, id, status, entityId);
  };
  const resolve = (kind: ChangeKind, id: string, approve: () => any, reject: () => any, entityId?: string | null) => {
    try {
      countResult(kind, id, approve(), entityId);
    } catch {
      try {
        countResult(kind, id, reject(), entityId);
      } catch {
        report.rejected += 1;
        upsertChange(kind, id, 'rejected', entityId);
      }
    }
  };
  const addMerge = (sourceId: string, targetId: string) => {
    if (!report.merges.some(merge => merge.sourceId === sourceId && merge.targetId === targetId)) {
      report.merges.push({ sourceId, targetId });
    }
  };

  const drainEnrichment = () => {
    const candidates = entitiesStore.listEntities({ workspaceId })
      .filter(entity => entity.status !== 'proposed'
        && entity.data?.aiPolicy !== 'locked'
        && entity.data?._enrichPending && typeof entity.data._enrichPending === 'object');
    if (!candidates.length) return;
    const ids = candidates.map(entity => entity.id);
    const result = entitiesStore.bulkAcceptEnrichUpdates(workspaceId, ids);
    report.enrichment.accepted += result.accepted;
    report.enrichment.fields += result.fields;
    report.enrichment.lore += result.lore;
    report.enrichment.links += result.links;
    report.enrichment.chapters += result.chapters;
    report.enrichment.skipped += result.skipped;
    const remaining = new Map(entitiesStore.listEntities({ workspaceId }).map(entity => [entity.id, entity]));
    for (const id of ids) {
      const pendingValue = remaining.get(id)?.data?._enrichPending;
      if (!pendingValue || (typeof pendingValue === 'object' && !Object.keys(pendingValue).length)) {
        if (!report.enrichment.acceptedIds.includes(id)) report.enrichment.acceptedIds.push(id);
      }
    }
  };

  const drainEntities = () => {
    for (const row of pending('roleplay_entity_changes', false, ['pending', 'conflicting'])) {
      const mergeEntity = (sourceId: string, targetId: string) => {
        entitiesStore.mergeEntity(sourceId, targetId);
        addMerge(sourceId, targetId);
      };
      try {
        const result = db.transaction(() => entities.applyEverythingChange(workspaceId, row.change_id, mergeEntity))();
        if (result.merge) addMerge(result.merge.sourceId, result.merge.targetId);
        countResult('entity', row.change_id, result.change, result.change.entityId);
      } catch {
        try {
          countResult('entity', row.change_id, entities.resolveChange(workspaceId, row.change_id, 'rejected'), row.entity_id);
        } catch {
          report.rejected += 1;
          upsertChange('entity', row.change_id, 'rejected', row.entity_id);
        }
      }
    }
  };

  const drainNarrative = () => {
    const rows = db.prepare(`
      SELECT events.event_id, evidence.origin_id FROM narrative_events events
      JOIN narrative_event_evidence evidence
        ON evidence.workspace_id = events.workspace_id AND evidence.event_id = events.event_id AND evidence.ordinal = 0
      WHERE events.workspace_id = ? AND events.status = 'proposed'
        AND COALESCE(events.provenance_interpreter, 'model') = 'model'
      ORDER BY events.narrative_sequence, events.event_id
    `).all(workspaceId) as Array<{ event_id: string; origin_id: string }>;
    for (const row of rows.filter(row => matches(row.origin_id) && activeOrigin(row.origin_id))) {
      resolve('narrative', row.event_id,
        () => narrative.resolveEvent(workspaceId, row.event_id, 'approved'),
        () => narrative.resolveEvent(workspaceId, row.event_id, 'rejected'));
    }
  };

  const drainMechanics = () => {
    const groups: Array<{
      kind: ChangeKind;
      table: string;
      approve: (id: string) => any;
      reject: (id: string) => any;
      validate?: (row: Record<string, any>) => boolean;
    }> = [
      {
        kind: 'resource', table: 'roleplay_resource_changes',
        approve: id => roleplay.resolveChange(workspaceId, id, 'approved'), reject: id => roleplay.resolveChange(workspaceId, id, 'rejected'),
        validate: row => {
          const definition = roleplay.listDefinitions(workspaceId).find(item => item.id === row.definition_id);
          return Boolean(definition?.enabled && (!row.maximum_delta || definition.aiChangesMaximum));
        },
      },
      {
        kind: 'progress', table: 'roleplay_progress_changes',
        approve: id => progression.resolveChange(workspaceId, id, 'approved'), reject: id => progression.resolveChange(workspaceId, id, 'rejected'),
        validate: row => {
          const settings = progression.getSettings(workspaceId);
          if (settings.mode === 'off' || !progression.progressingIds(workspaceId).includes(row.entity_id)) return false;
          if (row.kind === 'xp' && row.delta < 0 && settings.config.xp.aiOnlyAdds) return false;
          if (row.kind === 'attribute') {
            if (row.delta > 0 && !settings.config.attributes.aiRaises) return false;
            if (row.delta < 0 && !settings.config.attributes.aiLowers) return false;
          }
          return true;
        },
      },
      {
        kind: 'skill', table: 'roleplay_skill_changes',
        approve: id => skills.resolveChange(workspaceId, id, 'approved'), reject: id => skills.resolveChange(workspaceId, id, 'rejected'),
        validate: row => {
          const settings = skills.getSettings(workspaceId);
          if (!settings.enabled || !skills.learningIds(workspaceId).includes(row.entity_id)) return false;
          const { config } = settings;
          if (row.kind === 'create' && !config.aiCreates) return false;
          if (row.kind === 'assign' && !config.aiAssigns) return false;
          if (row.kind === 'rank') {
            const step = Math.sign(Number(row.next_rank) - Number(row.previous_rank));
            if (step > 0 && !config.aiRaises) return false;
            if (step < 0 && !config.aiLowers) return false;
          }
          return true;
        },
      },
      {
        kind: 'condition', table: 'roleplay_condition_changes',
        approve: id => conditions.resolveChange(workspaceId, id, 'approved'), reject: id => conditions.resolveChange(workspaceId, id, 'rejected'),
        validate: row => {
          const settings = conditions.getSettings(workspaceId);
          if (!settings.enabled) return false;
          const definition = conditions.listDefinitions(workspaceId).find(item => item.id === row.condition_id);
          return definition?.status !== 'proposed' || settings.aiCreates;
        },
      },
      { kind: 'inventory', table: 'roleplay_inventory_changes', approve: id => roleplay.resolveInventoryChange(workspaceId, id, 'approved'), reject: id => roleplay.resolveInventoryChange(workspaceId, id, 'rejected') },
      { kind: 'scene', table: 'roleplay_scene_changes', approve: id => roleplay.resolveSceneChange(workspaceId, id, 'approved'), reject: id => roleplay.resolveSceneChange(workspaceId, id, 'rejected') },
    ];
    for (const group of groups) {
      for (const row of pending(group.table)) {
        if (group.validate && !group.validate(row)) {
          countResult(group.kind, row.change_id, group.reject(row.change_id), row.entity_id);
          continue;
        }
        resolve(group.kind, row.change_id, () => group.approve(row.change_id), () => group.reject(row.change_id), row.entity_id);
      }
      refresh();
    }
  };

  const readers: Record<ChangeKind, (id: string) => any> = {
    entity: id => entities.listChanges(workspaceId).find(change => change.id === id),
    narrative: id => narrative.getEvent(workspaceId, id),
    resource: id => roleplay.listChanges(workspaceId).find(change => change.id === id),
    progress: id => progression.listChanges(workspaceId).find(change => change.id === id),
    skill: id => skills.listChanges(workspaceId).find(change => change.id === id),
    condition: id => conditions.listChanges(workspaceId).find(change => change.id === id),
    inventory: id => roleplay.listInventoryChanges(workspaceId).find(change => change.id === id),
    scene: id => roleplay.listSceneChanges(workspaceId).find(change => change.id === id),
  };
  const refresh = () => {
    for (const change of report.changes) {
      const current = readers[change.kind](change.id);
      if (current) {
        change.status = current.status;
        if (current.entityId !== undefined) change.entityId = current.entityId;
      }
    }
  };

  if (enrichmentOnly) {
    drainEnrichment();
  } else {
    if (backlog) drainEnrichment();
    drainEntities();
    refresh();
    drainNarrative();
    refresh();
    drainMechanics();
  }
  refresh();
  return report;
}
