import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, CheckCircle2, Clock3, Drama, Loader2, MapPin, Scale, UserRound } from 'lucide-react';
import { formatWorldDate } from '../features/worldbuild/WorldDateInput';
import Toggle from './ui/Toggle';
import { locationPresenceOptions, meta } from '../features/worldbuild/worldbuildConfig';
import { ConfigSection } from '../features/configuration/ConfigParts';
import SceneBlock from '../features/configuration/roleplay/SceneBlock';
import NarrativeStateSection from '../features/configuration/roleplay/NarrativeStateSection';
import CleanupDialog from '../features/configuration/roleplay/CleanupDialog';
import { conditionChangeItems, skillChangeItems } from '../features/roleplay/changeKinds';
import { effectivePolicy, policySelection } from '../features/configuration/roleplay/policy-mode';

const EMPTY_SETTINGS = { playerEntityId: null, locationEntityId: null, activeSceneId: null, scenarioName: '', scenarioSummary: '', defaultUpdatePolicy: 'review', autoApplyAll: false, entityCreation: {} };
const EMPTY_SCENE = { locationId: null, participantIds: [], possibleObserverIds: [], nearbyIds: [], objectIds: [] };
const EMPTY_PROGRESSION = { mode: 'off', members: [], progressingIds: [], playerEntityId: null, config: { policy: 'review', xp: { firstGoal: 1000, growth: 'add', growthAmount: 500, maxLevel: null, guidance: '', aiOnlyAdds: true }, attributes: { aiRaises: true, aiLowers: false, guidance: '' } } };
const JOB_STALE_AFTER = 120000;

const RESOLVERS = {
  entity: 'resolveRoleplayEntityChange',
  narrative: 'resolveNarrativeStateEvent',
  scene: 'resolveRoleplaySceneChange',
  inventory: 'resolveRoleplayInventoryChange',
  resource: 'resolveRoleplayResourceChange',
  progress: 'resolveRoleplayProgressChange',
  skill: 'resolveRoleplaySkillChange',
  condition: 'resolveRoleplayConditionChange'
};

const isPending = change => change.status === 'pending' || change.status === 'proposed' || change.status === 'conflicting';
const eventTime = record => Date.parse(record.resolvedAt || record.proposal?.provenance?.createdAt || '') || 0;

/**
 * Roleplay in Configuration: the switch, the live scene and Narrative State. The world's rules
 * (resources, progression, time costs) live in Worldbuild and are only summarised here.
 */
export default function RoleplayModeSection({ workspaceId, api, showToast, registerSection, onStatusChange, onScrollTo }) {
  const [enabled, setEnabled] = useState(false);
  const [config, setConfig] = useState(null);
  const [settings, setSettings] = useState(EMPTY_SETTINGS);
  const [scene, setScene] = useState(EMPTY_SCENE);
  const [entities, setEntities] = useState([]);
  const [now, setNow] = useState(() => Date.now());
  const [compaction, setCompaction] = useState(null);
  const [compactionBusy, setCompactionBusy] = useState(false);
  const [rereading, setRereading] = useState(() => new Set());
  const loadRef = useRef(0);
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;

  const load = useCallback(async () => {
    const request = ++loadRef.current;
    const [mode, result, worldbuild] = await Promise.all([
      api.getWorkspaceExperienceMode(workspaceId),
      api.getRoleplayConfiguration(workspaceId),
      api.listEntities(workspaceId)
    ]);
    if (request !== loadRef.current || workspaceRef.current !== workspaceId) return;
    if (!mode?.success) throw new Error(mode?.error || 'Could not load the workspace mode.');
    if (!result?.success) throw new Error(result?.error || 'Could not load Roleplay.');
    setEnabled(mode.mode === 'roleplay');
    setConfig(result);
    setSettings(result.settings || EMPTY_SETTINGS);
    setScene(result.scene || EMPTY_SCENE);
    setEntities(((worldbuild?.success ? worldbuild.entities : []) || []).filter(entity => entity.status !== 'proposed'));
  }, [api, workspaceId]);

  useEffect(() => {
    setConfig(null);
    setCompaction(null);
    load().catch(error => showToast(error.message, 'error'));
  }, [load, showToast]);

  useEffect(() => {
    const refresh = event => {
      if (!event.detail?.workspaceId || event.detail.workspaceId === workspaceId) load().catch(error => showToast(error.message, 'error'));
    };
    window.addEventListener('roleplay-state-change', refresh);
    const unsubscribe = api.onRoleplayResourceChanges?.(payload => {
      if (payload?.workspaceId === workspaceId) load().catch(error => showToast(error.message, 'error'));
    });
    return () => {
      window.removeEventListener('roleplay-state-change', refresh);
      unsubscribe?.();
      loadRef.current += 1;
    };
  }, [api, load, showToast, workspaceId]);

  const jobs = config?.narrativeJobs || [];
  useEffect(() => {
    if (!jobs.some(job => job.status === 'processing')) return undefined;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(interval);
  }, [jobs]);

  const groups = useMemo(() => ({
    actors: entities.filter(entity => entity.type === 'Characters' || (entity.type === 'Creatures' && (entity.data?.scope || 'individual') !== 'group')),
    locations: entities.filter(entity => entity.type === 'Locations'),
    items: entities.filter(entity => entity.type === 'Items'),
    races: entities.filter(entity => entity.type === 'Races'),
    species: entities.filter(entity => entity.type === 'Creatures' && entity.data?.scope === 'group')
  }), [entities]);
  const names = useMemo(() => new Map(entities.map(entity => [entity.id, entity.canonicalName])), [entities]);
  const locationOptions = useMemo(() => locationPresenceOptions(groups.locations), [groups.locations]);
  const definitions = config?.definitions || [];
  const traits = config?.traits || [];
  const progression = config?.progression || EMPTY_PROGRESSION;

  const { pending, recent } = useMemo(() => {
    if (!config) return { pending: [], recent: [] };
    const definitionNames = new Map(definitions.map(definition => [definition.id, definition.name]));
    const traitNames = new Map(traits.map(trait => [trait.id, trait.name]));
    const all = [
      ...(config.entityChanges || []).map(change => ({ ...change, kind: 'entity' })),
      ...(config.narrativeEvents || []).map(record => ({ id: record.proposal.changeSet.event.id, kind: 'narrative', status: record.status, record, createdAt: eventTime(record) })),
      ...(config.sceneChanges || []).map(change => ({ ...change, kind: 'scene' })),
      ...(config.inventoryChanges || []).map(change => ({ ...change, kind: 'inventory' })),
      ...(config.changes || []).map(change => ({ ...change, kind: 'resource', definitionName: definitionNames.get(change.definitionId) })),
      ...(config.progressChanges || []).map(change => ({ ...change, kind: 'progress', progressKind: change.kind, traitName: traitNames.get(change.traitId) })),
      ...skillChangeItems(config),
      ...conditionChangeItems(config)
    ];
    const done = all.filter(change => {
      if (change.kind === 'narrative') return change.status === 'approved';
      if (change.status !== 'applied') return false;
      if (change.kind === 'scene') return change.source === 'ai' && Object.hasOwn(change.patch || {}, 'locationId');
      if (change.kind === 'resource') return change.source === 'ai';
      if (change.kind === 'progress') return change.source === 'ai' || change.source === 'level';
      if (change.kind === 'skill') return change.source === 'ai';
      if (change.kind === 'inventory') return change.source === 'ai';
      return true;
    });
    return {
      pending: all.filter(isPending).sort((left, right) => (left.createdAt || 0) - (right.createdAt || 0)),
      recent: done.sort((left, right) => (right.resolvedAt || right.createdAt || 0) - (left.resolvedAt || left.createdAt || 0)).slice(0, 40)
    };
  }, [config, definitions, traits]);

  const updating = rereading.size > 0 || jobs.some(job => job.status === 'processing' && now - job.updatedAt <= JOB_STALE_AFTER);
  const delayedJobs = jobs.filter(job => !rereading.has(job.originId) && (job.status === 'failed' || (job.status === 'processing' && now - job.updatedAt > JOB_STALE_AFTER)));

  useEffect(() => { onStatusChange?.({ enabled, pendingCount: pending.length }); }, [enabled, onStatusChange, pending.length]);

  const toggle = async next => {
    setEnabled(next);
    window.dispatchEvent(new CustomEvent('roleplay-mode-change', { detail: { workspaceId, enabled: next } }));
    const result = await api.setWorkspaceExperienceMode(workspaceId, next ? 'roleplay' : 'standard');
    if (!result?.success) {
      setEnabled(!next);
      window.dispatchEvent(new CustomEvent('roleplay-mode-change', { detail: { workspaceId, enabled: !next } }));
      showToast(result?.error || 'Could not turn Roleplay on or off.', 'error');
    }
  };

  const announce = () => window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
  const saveSettings = async patch => {
    const next = { ...settings, ...patch };
    setSettings(next);
    const result = await api.saveRoleplaySettings(workspaceId, next);
    if (!result?.success) {
      showToast(result?.error || 'Could not save.', 'error');
      await load();
      return;
    }
    setSettings(result.settings);
    await load();
    announce();
  };
  const saveScene = async patch => {
    setScene(current => ({ ...current, ...patch }));
    const result = await api.saveRoleplayScene(workspaceId, patch);
    if (!result?.success) {
      showToast(result?.error || 'Could not save the scene.', 'error');
      await load();
      return;
    }
    setScene(result.scene);
    announce();
  };

  const resolve = async (item, decision, classification) => {
    const method = api[RESOLVERS[item.kind]];
    if (!method) return;
    const result = item.kind === 'entity' && classification
      ? await method(workspaceId, item.id, decision, classification)
      : await method(workspaceId, item.id, decision);
    if (!result?.success) {
      showToast(result?.error || 'Could not resolve the change.', 'error');
      return;
    }
    await load();
    announce();
  };
  const resolveMany = async (items, decision) => {
    let failed = 0;
    for (const item of items) {
      const result = await api[RESOLVERS[item.kind]]?.(workspaceId, item.id, decision);
      if (!result?.success) failed += 1;
    }
    if (failed) showToast(`${failed} ${failed === 1 ? 'change' : 'changes'} could not be resolved.`, 'error');
    await load();
    announce();
  };
  const reprocess = async originId => {
    if (rereading.has(originId)) return;
    setRereading(current => new Set(current).add(originId));
    try {
      const result = await api.reprocessNarrativeStateTurn(workspaceId, originId);
      if (!result?.success) return showToast(result?.error || 'Could not read the turn again.', 'error');
      showToast('The turn was read again.', 'success');
      await load();
    } finally {
      setRereading(current => {
        const next = new Set(current);
        next.delete(originId);
        return next;
      });
    }
  };

  const previewCompaction = async () => {
    setCompactionBusy(true);
    try {
      const result = await api.compactNarrativeState(workspaceId, false);
      if (!result?.success) throw new Error(result?.error || 'Could not check the records.');
      if (!result.report.retired) showToast('Nothing to tidy. Every stored record is unique and current.', 'success');
      else setCompaction(result.report);
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setCompactionBusy(false);
    }
  };
  const applyCompaction = async () => {
    setCompactionBusy(true);
    try {
      const result = await api.compactNarrativeState(workspaceId, true);
      if (!result?.success) throw new Error(result?.error || 'Could not tidy the records.');
      setCompaction(null);
      showToast(`${result.report.retired} ${result.report.retired === 1 ? 'record' : 'records'} retired.`, 'success');
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setCompactionBusy(false);
    }
  };

  const problems = [
    ...delayedJobs.map(job => ({
      key: `job:${job.originId}`,
      tone: 'warning',
      title: job.status === 'failed' ? 'A turn failed to update' : 'A turn stopped while updating',
      detail: `${job.error ? `${job.error} ` : ''}The record may be behind the chat until this turn is read again.`,
      action: 'Try again',
      onFix: () => reprocess(job.originId)
    })),
    ...(config?.stalledStoryJobs || []).filter(job => !rereading.has(job.originId)).map(job => ({
      key: `story:${job.originId}`,
      tone: 'warning',
      title: "A turn's story was not recorded",
      detail: `${job.error ? `${job.error} ` : ''}It failed ${job.attempts} times, so later turns stopped trying. What lasts from it is missing from the story until it is read again.`,
      action: 'Try again',
      onFix: () => reprocess(job.originId)
    })),
    ...(config?.pendingNarrativeTurn && !rereading.has(config.pendingNarrativeTurn.originId) ? [{
      key: 'kept-reply',
      tone: 'info',
      title: "The reply you kept isn't in the record yet",
      detail: 'A switched or regenerated reply is read once, when you continue. Update now to see it sooner.',
      action: 'Update now',
      onFix: () => reprocess(config.pendingNarrativeTurn.originId)
    }] : [])
  ];

  const player = entities.find(entity => entity.id === settings.playerEntityId);
  const location = entities.find(entity => entity.id === scene.locationId);
  const narrativeSummary = updating
    ? { text: 'Reading the last reply', className: 'text-status-info' }
    : pending.length
      ? { text: `${pending.length} waiting`, className: 'text-status-warning' }
      : { text: 'Up to date', className: 'text-text-primary' };

  return (
    <>
      <ConfigSection
        id="roleplay"
        sectionRef={registerSection?.('roleplay')}
        icon={Drama}
        title="Roleplay"
        description={enabled
          ? 'Turning it off keeps every scene, value and history entry for later.'
          : 'Play inside the story. The AI keeps track of the scene, the clock, resources such as Health, and what each character knows.'}
        action={<Toggle checked={enabled} onChange={toggle} ariaLabel="Roleplay" />}
      >
        {enabled && config && (
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusToken icon={UserRound} label="Playing as" value={player?.canonicalName || 'No one yet'} dot={player ? meta(player.type).dot : null} onClick={() => onScrollTo?.('roleplay-scene')} />
              <StatusToken icon={MapPin} label="Location" value={location?.canonicalName || 'Not set'} dot={location ? meta('Locations').dot : null} onClick={() => onScrollTo?.('roleplay-scene')} />
              {config.clock && config.calendar && <StatusToken icon={CalendarClock} label="Story clock" value={formatWorldDate(config.calendar, config.clock, true)} tooltip="The story's day and time. The Roleplay panel moves it." onClick={() => onScrollTo?.('roleplay-scene')} />}
              <StatusToken icon={updating ? Loader2 : pending.length ? Clock3 : CheckCircle2} spin={updating} label="Narrative State" value={narrativeSummary.text} className={narrativeSummary.className} onClick={() => onScrollTo?.('narrative-state')} />
              <span className="flex-1" />
              <StatusToken icon={Scale} label="World rules" value={describeRules(definitions, progression, config.timeMatrix, config.skills)} tooltip="They belong to the world. Opens Rules in Worldbuild." onClick={() => window.dispatchEvent(new CustomEvent('open-worldbuild-surface', { detail: { surface: 'rules' } }))} />
            </div>
            <SceneBlock
              sectionRef={registerSection?.('roleplay-scene')}
              settings={settings}
              scene={scene}
              groups={groups}
              locationOptions={locationOptions}
              onSaveSettings={saveSettings}
              onDraftSettings={patch => setSettings(current => ({ ...current, ...patch }))}
              onSaveScene={saveScene}
              onKnowEachOther={async memberIds => {
                const result = await api.worldbuildKnowEachOther({ workspaceId, memberIds });
                if (!result?.success) return showToast(result?.error || 'Could not save who knows whom.', 'error');
                showToast(result.added ? `The ${memberIds.length} people here now know each other.` : 'They already knew each other.', 'success');
              }}
            />
          </div>
        )}
      </ConfigSection>

      {enabled && config && (
        <>
          <NarrativeStateSection
            sectionRef={registerSection?.('narrative-state')}
            policy={effectivePolicy(settings.defaultUpdatePolicy, settings.autoApplyAll)}
            autoApplyAll={settings.autoApplyAll}
            onPolicy={mode => {
              const selection = policySelection(settings.defaultUpdatePolicy, settings.autoApplyAll, mode);
              saveSettings(selection.autoApplyAll
                ? { autoApplyAll: true }
                : { autoApplyAll: false, defaultUpdatePolicy: selection.storedPolicy });
            }}
            creation={settings.entityCreation}
            onCreation={entityCreation => saveSettings({ entityCreation })}
            pending={pending}
            recent={recent}
            problems={problems}
            updating={updating}
            metrics={config.narrativeMetrics || []}
            names={names}
            onResolve={resolve}
            onResolveMany={resolveMany}
            onReprocess={reprocess}
            onTidy={previewCompaction}
            tidyBusy={compactionBusy && !compaction}
          />
        </>
      )}

      {compaction && <CleanupDialog report={compaction} busy={compactionBusy} onCancel={() => setCompaction(null)} onApply={applyCompaction} />}
    </>
  );
}

function describeRules(definitions, progression, timeMatrix, skills) {
  const style = progression?.mode === 'levels' ? 'Levels and attributes' : null;
  const ranges = timeMatrix?.categories?.length || 0;
  const skillCount = (skills?.catalog || []).filter(skill => skill.status === 'confirmed').length;
  const parts = [
    `${definitions.length} ${definitions.length === 1 ? 'resource' : 'resources'}`,
    style || 'no progression',
    skills?.enabled ? `${skillCount} ${skillCount === 1 ? 'skill' : 'skills'}` : 'no skills',
    `${ranges} time ${ranges === 1 ? 'range' : 'ranges'}`
  ];
  return parts.join(' · ');
}

// One fact per token: an icon, the value, and the label in its tooltip.
function StatusToken({ icon: Icon, label, value, dot, onClick, tooltip, className = 'text-text-primary', spin = false }) {
  return (
    <button type="button" onClick={onClick} data-tooltip={tooltip || label} aria-label={`${label}: ${value}`} className="inline-flex h-8 min-w-0 max-w-full items-center gap-2 whitespace-nowrap rounded-full border border-border-subtle bg-surface-inset px-3 text-[0.8125rem] transition-colors hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
      <Icon aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 text-text-muted ${spin ? 'animate-spin motion-reduce:animate-none' : ''}`} />
      {dot && <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />}
      <span className={`truncate font-medium ${className}`}>{value}</span>
    </button>
  );
}
