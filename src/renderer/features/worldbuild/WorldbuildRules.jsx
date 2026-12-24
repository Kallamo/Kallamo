import { Award, Check, ChevronsUp, Clock3, Gauge, HeartPulse, Info, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SegmentedControl from '../../components/ui/SegmentedControl';
import ResourcesSection from '../configuration/roleplay/ResourcesSection';
import ProgressionSection from '../configuration/roleplay/ProgressionSection';
import TimeCostsSection from '../configuration/roleplay/TimeCostsSection';
import { locationSizeOf } from '../../../shared/location-sizes';
import SkillsSection from '../configuration/roleplay/SkillsSection';
import ConditionsSection from '../configuration/roleplay/ConditionsSection';

const EMPTY_SKILLS = { enabled: false, members: [], learningIds: [], playerEntityId: null, catalog: [], config: { policy: 'review', ranks: ['Novice', 'Apprentice', 'Competent', 'Master'], aiAssigns: true, aiRaises: true, aiLowers: false, aiCreates: false, guidance: '' } };
const EMPTY_CONDITIONS = { enabled: true, updatePolicy: 'review', aiCreates: true, catalog: [], active: [] };
const EMPTY_PROGRESSION = { mode: 'off', members: [], progressingIds: [], playerEntityId: null, config: { policy: 'review', xp: { firstGoal: 1000, growth: 'add', growthAmount: 500, maxLevel: null, guidance: '', aiOnlyAdds: true }, attributes: { aiRaises: true, aiLowers: false, guidance: '' } } };

/**
 * How this world works in roleplay: its resources, how characters grow, their skills, their conditions, and what time costs.
 * The rules belong to the world, so they live here and travel with its export.
 */
// Calls that write rules. Each tab saves as you go, so the page shows when a write runs
// and whether the last one landed.
const WRITES = /^(save|set|delete|remove|change|resolve)Roleplay/;

export default function WorldbuildRules({ workspaceId, api: baseApi, showToast, entities, worldName, onOpenCalendar, onOpenEntity }) {
  const [tab, setTab] = useState('resources');
  const [config, setConfig] = useState(null);
  const [saveState, setSaveState] = useState({ status: 'idle', retry: null });
  const pending = useRef(0);
  // The proxy wraps an empty object, not the API: the preload's methods are read-only and
  // non-configurable, and a proxy may not hand back anything else for those.
  const api = useMemo(() => new Proxy({}, {
    get(_, key) {
      const value = baseApi[key];
      if (typeof value !== 'function' || !WRITES.test(String(key))) return value;
      return async (...args) => {
        pending.current += 1;
        setSaveState({ status: 'saving', retry: null });
        try {
          const result = await value.apply(baseApi, args);
          pending.current -= 1;
          if (result && result.success === false) setSaveState({ status: 'error', retry: () => api[key](...args) });
          else if (!pending.current) setSaveState(current => current.status === 'error' ? current : { status: 'saved', retry: null });
          return result;
        } catch (error) {
          pending.current -= 1;
          setSaveState({ status: 'error', retry: () => api[key](...args) });
          throw error;
        }
      };
    }
  }), [baseApi]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    const result = await api.getRoleplayConfiguration(workspaceId);
    if (!result?.success) return showToast(result?.error || 'Could not load the rules.', 'error');
    setConfig(result);
  }, [api, showToast, workspaceId]);

  useEffect(() => { load(); }, [load]);
  // Saved only confirms the last write, so it steps aside after a moment; an error stays until handled.
  useEffect(() => {
    if (saveState.status !== 'saved') return undefined;
    const timer = setTimeout(() => setSaveState(current => current.status === 'saved' ? { status: 'idle', retry: null } : current), 3000);
    return () => clearTimeout(timer);
  }, [saveState]);
  useEffect(() => {
    const refresh = event => { if (!event.detail?.workspaceId || event.detail.workspaceId === workspaceId) load(); };
    window.addEventListener('roleplay-state-change', refresh);
    return () => window.removeEventListener('roleplay-state-change', refresh);
  }, [load, workspaceId]);

  const confirmed = useMemo(() => entities.filter(entity => entity.status !== 'proposed'), [entities]);
  const groups = useMemo(() => ({
    actors: confirmed.filter(entity => entity.type === 'Characters' || (entity.type === 'Creatures' && (entity.data?.scope || 'individual') !== 'group')),
    races: confirmed.filter(entity => entity.type === 'Races'),
    species: confirmed.filter(entity => entity.type === 'Creatures' && entity.data?.scope === 'group')
  }), [confirmed]);
  const names = useMemo(() => new Map(confirmed.map(entity => [entity.id, entity.canonicalName])), [confirmed]);
  // A location with no size gives no travel step, so a move to or from it is the narrator's call.
  const unsizedLocations = useMemo(() => confirmed
    .filter(entity => entity.type === 'Locations' && !locationSizeOf(entity))
    .sort((a, b) => String(a.canonicalName).localeCompare(String(b.canonicalName))), [confirmed]);

  const changed = async () => {
    await load();
    window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
  };
  const saveTimeMatrix = async matrix => {
    const result = await api.saveRoleplayTimeMatrix(workspaceId, matrix);
    if (!result?.success) return showToast(result?.error || 'Could not save the time costs.', 'error');
    await changed();
  };

  const definitions = config?.definitions || [];
  const progression = config?.progression || EMPTY_PROGRESSION;
  const skills = config?.skills || EMPTY_SKILLS;
  const conditions = config?.conditions || EMPTY_CONDITIONS;
  const autoApplyAll = config?.settings?.autoApplyAll === true;
  const changeAutoApplyAll = async value => {
    const result = await api.saveRoleplaySettings(workspaceId, { autoApplyAll: value });
    if (!result?.success) return showToast(result?.error || 'Could not save the AI policy.', 'error');
    await changed();
  };

  return (
    <div className="flex flex-col gap-5 px-5 py-6 sm:px-8">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
          <div className="min-w-0 flex-1">
            <h1 className="text-[1.75rem] font-bold leading-tight text-text-primary">{worldName ? `${worldName} rules` : 'Rules'}</h1>
            <p className="mt-1 text-[0.8125rem] text-text-secondary">How this world works in roleplay. They travel with the world when you export it.</p>
          </div>
          <SaveStatus state={saveState} onRetry={async () => { await saveState.retry?.(); await load(); }} />
        </div>
        <SegmentedControl
          className="glass-panel"
          collapse="lg"
          label="Rules"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'resources', icon: Gauge, label: 'Resources', count: definitions.length },
            { value: 'progression', icon: ChevronsUp, label: 'Progression', count: progression.mode === 'levels' ? (config?.traits || []).length : undefined },
            { value: 'skills', icon: Award, label: 'Skills', count: skills.enabled ? skills.catalog.filter(skill => skill.status === 'confirmed').length : undefined },
            { value: 'conditions', icon: HeartPulse, label: 'Conditions', count: conditions.enabled ? conditions.catalog.filter(condition => condition.status === 'confirmed').length : undefined },
            { value: 'time', icon: Clock3, label: 'Time costs' }
          ]}
        />
      </div>

      <div className="glass-panel rounded-surface border border-border-subtle bg-surface-panel/80 p-5 sm:p-6">
        {!config ? (
          <p className="text-[0.8125rem] text-text-muted">Loading the rules…</p>
        ) : tab === 'resources' ? (
          <ResourcesSection
            embedded
            workspaceId={workspaceId}
            api={api}
            showToast={showToast}
            definitions={definitions}
            assignments={config.assignments || []}
            groups={groups}
            names={names}
            levels={progression.mode === 'levels'}
            defaultPolicy={config.settings?.defaultUpdatePolicy || 'review'}
            autoApplyAll={autoApplyAll}
            onAutoApplyAll={changeAutoApplyAll}
            onChanged={changed}
          />
        ) : tab === 'progression' ? (
          <ProgressionSection
            embedded
            workspaceId={workspaceId}
            api={api}
            showToast={showToast}
            progression={progression}
            traits={config.traits || []}
            definitions={definitions}
            groups={groups}
            names={names}
            autoApplyAll={autoApplyAll}
            onAutoApplyAll={changeAutoApplyAll}
            onChanged={changed}
          />
        ) : tab === 'skills' ? (
          <SkillsSection
            embedded
            workspaceId={workspaceId}
            api={api}
            showToast={showToast}
            skills={skills}
            changes={config.skillChanges || []}
            groups={groups}
            names={names}
            autoApplyAll={autoApplyAll}
            onAutoApplyAll={changeAutoApplyAll}
            onChanged={changed}
          />
        ) : tab === 'conditions' ? (
          <ConditionsSection
            embedded
            workspaceId={workspaceId}
            api={api}
            showToast={showToast}
            conditions={conditions}
            changes={config.conditionChanges || []}
            definitions={definitions}
            names={names}
            autoApplyAll={autoApplyAll}
            onAutoApplyAll={changeAutoApplyAll}
            onChanged={changed}
          />
        ) : (
          <TimeCostsSection
            matrix={config.timeMatrix || { categories: [], travel: [] }}
            unsizedLocations={unsizedLocations}
            calendar={config.calendar}
            onSave={saveTimeMatrix}
            onOpenCalendar={onOpenCalendar}
            onOpenEntity={onOpenEntity}
          />
        )}
      </div>
    </div>
  );
}

// A small pill, so the status reads on top of the world's background image.
const STATUS_PILL = 'inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border bg-surface-overlay/70 px-2.5 text-xs backdrop-blur-sm';

function SaveStatus({ state, onRetry }) {
  if (state.status === 'saving') return <span role="status" className={`${STATUS_PILL} border-border-default text-text-secondary`}><RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-accent" />Saving…</span>;
  if (state.status === 'saved') return <span role="status" className={`${STATUS_PILL} border-status-success/25 text-text-secondary`}><Check aria-hidden="true" className="h-3.5 w-3.5 text-status-success" />Saved</span>;
  if (state.status === 'error') {
    return (
      <span role="alert" className={`${STATUS_PILL} border-status-danger/35 text-status-danger`}>
        <Info aria-hidden="true" className="h-3.5 w-3.5" />Not saved.
        {state.retry && <button type="button" onClick={onRetry} className="font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">Retry</button>}
      </span>
    );
  }
  return null;
}
