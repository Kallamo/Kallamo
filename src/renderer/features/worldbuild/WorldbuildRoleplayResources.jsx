import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Check, ChevronsUp, Gauge, History, Pencil, Plus, RotateCcw } from 'lucide-react';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import Popover from '../../components/ui/Popover';
import NumberInput from '../../components/ui/NumberInput';
import Checkbox from '../../components/ui/Checkbox';
import CollapsibleSection from '../../components/ui/CollapsibleSection';
import ConditionChips from '../roleplay/ConditionChips';
import { meta } from './worldbuildConfig';
import HistoryList from '../configuration/roleplay/HistoryList';
import { ReasonInput } from '../configuration/ConfigParts';

const TRAITS_SHOWN = 8;

// Strength reads STR, Willpower WIL: three letters keep every cell the same width.
const abbreviate = name => {
  const own = String(name || '').match(/\(([^)]{1,4})\)/);
  return own ? own[1].toUpperCase() : String(name || '').replace(/[^\p{L}]/gu, '').slice(0, 3).toUpperCase() || '?';
};
const numberField = 'wb-input rounded-md border border-border-default bg-surface-input px-2 text-right tabular-nums text-text-primary focus:border-accent/70 focus:outline-none focus:ring-2 focus:ring-accent/20';
const format = value => Number(value).toLocaleString('en-US');
const percent = (value, minimum, maximum) => Math.max(0, Math.min(100, ((value - minimum) / Math.max(1, maximum - minimum)) * 100));

// A number field that only reports valid numbers inside its range, for the sheet's edit mode.
function SheetNumber({ value, onChange, className, ariaLabel, min, max, integer = true }) {
  return (
    <NumberInput
      aria-label={ariaLabel}
      className={`${numberField} ${className}`}
      value={value}
      min={min}
      max={max}
      integer={integer}
      onChange={onChange}
    />
  );
}

// One choice for every sheet: opening the block on one character opens it on the next.
const OPEN_KEY = 'kallamo.worldbuild.roleplayState';
const readOpen = () => { try { return localStorage.getItem(OPEN_KEY) === 'open'; } catch { return false; } };

/** What the AI wants to change waits here and in Narrative State, and can be approved without editing. */
export default function WorldbuildRoleplayResources({ workspaceId, entity, entities = [], api, showToast, onOpen }) {
  const [open, setOpen] = useState(readOpen);
  const [conditions, setConditions] = useState({ enabled: false, catalog: [], active: [] });
  const [resources, setResources] = useState([]);
  const [progress, setProgress] = useState(null);
  const [pending, setPending] = useState([]);
  const [definitions, setDefinitions] = useState([]);
  const [history, setHistory] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [showAllTraits, setShowAllTraits] = useState(false);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    const [resourceResult, progressResult, config, conditionResult] = await Promise.all([
      api.getRoleplayEntityResources?.(workspaceId, entity.id),
      api.getRoleplayEntityProgress?.(workspaceId, entity.id),
      api.getRoleplayConfiguration?.(workspaceId),
      api.listRoleplayEntityConditions?.(workspaceId, entity.id).catch(() => null)
    ]);
    if (request !== requestRef.current) return;
    setConditions(conditionResult?.success
      ? { enabled: Boolean(conditionResult.enabled), catalog: conditionResult.catalog || [], active: conditionResult.active || [] }
      : { enabled: false, catalog: [], active: [] });
    setResources(resourceResult?.resources || []);
    setProgress(progressResult?.success ? progressResult.progress : null);
    setDefinitions(config?.definitions || []);
    const traitNames = new Map((config?.traits || []).map(trait => [trait.id, trait.name]));
    const definitionNames = new Map((config?.definitions || []).map(definition => [definition.id, definition.name]));
    setPending([
      ...(config?.progressChanges || [])
        .filter(change => change.entityId === entity.id && change.status === 'pending')
        .map(change => ({ ...change, area: 'progress', traitName: traitNames.get(change.traitId) })),
      ...(config?.changes || [])
        .filter(change => change.entityId === entity.id && change.status === 'pending')
        .map(change => ({ ...change, area: 'resource', definitionName: definitionNames.get(change.definitionId) }))
    ]);
  }, [api, entity.id, workspaceId]);

  useEffect(() => { setDraft(null); load(); }, [load]);
  useEffect(() => {
    const refresh = event => { if (!event.detail?.workspaceId || event.detail.workspaceId === workspaceId) load(); };
    window.addEventListener('roleplay-state-change', refresh);
    const unsubscribe = api.onRoleplayResourceChanges?.(payload => { if (payload?.workspaceId === workspaceId) load(); });
    return () => { window.removeEventListener('roleplay-state-change', refresh); unsubscribe?.(); };
  }, [api, load, workspaceId]);

  const progresses = Boolean(progress?.progresses);
  const levels = progresses && progress.mode === 'levels';
  // Conditions alone only earn the section when the world has some to give.
  const offersConditions = conditions.enabled && (conditions.catalog.length > 0 || conditions.active.length > 0);
  if (!resources.length && !levels && !offersConditions && !pending.length) return null;
  const editing = Boolean(draft);
  const announce = () => window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));

  const toggleOpen = next => {
    setOpen(next);
    try { localStorage.setItem(OPEN_KEY, next ? 'open' : 'closed'); } catch { /* the choice just is not remembered */ }
  };
  const setCondition = async (conditionId, active) => {
    const result = await api.setRoleplayEntityCondition(workspaceId, entity.id, conditionId, active);
    if (!result?.success) return showToast(result?.error || 'Could not change the condition.', 'error');
    await load();
    announce();
  };
  const startEdit = () => { setOpen(true); setDraft({
    level: progress?.level ?? 1,
    xp: progress?.xp ?? 0,
    attributes: Object.fromEntries((progress?.attributes || []).map(item => [item.traitId, item.value])),
    resources: Object.fromEntries(resources.map(item => [item.definitionId, item.current])),
    adjustments: Object.fromEntries(resources.map(item => [item.definitionId, item.parts.adjustment || ''])),
    reasons: {}
  }); };
  const setPart = (part, key, value) => setDraft(current => ({ ...current, [part]: { ...current[part], [key]: value } }));

  // Only what changed is written, so an untouched number keeps its race bonus and history quiet.
  const save = async () => {
    setSaving(true);
    try {
      const calls = [];
      if (levels && draft.level !== progress.level) calls.push(() => api.setRoleplayEntityProgress(workspaceId, entity.id, { kind: 'level', value: draft.level }));
      if (levels && draft.xp !== progress.xp) calls.push(() => api.setRoleplayEntityProgress(workspaceId, entity.id, { kind: 'xp', value: draft.xp }));
      if (levels) progress.attributes.forEach(item => {
        if (draft.attributes[item.traitId] !== item.value) calls.push(() => api.setRoleplayEntityProgress(workspaceId, entity.id, { kind: 'attribute', traitId: item.traitId, value: draft.attributes[item.traitId] }));
      });
      resources.forEach(item => {
        const maximumDelta = (Number(draft.adjustments[item.definitionId]) || 0) - item.parts.adjustment;
        if (draft.resources[item.definitionId] !== item.current || maximumDelta) calls.push(() => api.changeRoleplayResource({
          id: crypto.randomUUID(), workspaceId, definitionId: item.definitionId, entityId: entity.id,
          value: Number(draft.resources[item.definitionId]), maximumDelta, source: 'manual', provenanceId: 'worldbuild-entity-sheet',
          reason: maximumDelta ? String(draft.reasons[item.definitionId] || '').trim() : ''
        }));
      });
      for (const call of calls) {
        const result = await call();
        if (!result?.success) throw new Error(result?.error || 'Could not save a value.');
      }
      setDraft(null);
      await load();
      if (calls.length) announce();
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setSaving(false);
    }
  };
  const resolve = async (change, decision) => {
    const method = change.area === 'resource' ? api.resolveRoleplayResourceChange : api.resolveRoleplayProgressChange;
    const result = await method(workspaceId, change.id, decision);
    if (!result?.success) return showToast(result?.error || 'Could not resolve the change.', 'error');
    await load();
    announce();
  };
  const openHistory = async () => {
    const result = await api.getRoleplayEntityHistory?.(workspaceId, entity.id, 80);
    setHistory(result?.success ? result.history || [] : []);
  };

  const pendingByTrait = new Map(pending.filter(change => change.area === 'progress' && change.kind === 'attribute').map(change => [change.traitId, change]));
  const through = progress?.progressesThrough;
  const throughLabel = !through || through.targetType === 'player' || through.targetType === 'entity' ? ''
    : through.targetType === 'everyone' ? 'Progresses: everyone does'
      : through.targetType === 'type' ? `Progresses: all ${through.targetId === 'Creatures' ? 'specific beings' : 'characters'}`
        : `Progresses as a member of ${entities.find(item => item.id === through.targetId)?.canonicalName || 'a group'}`;
  const colors = new Map(definitions.map(definition => [definition.id, definition.color]));
  const headerButton = 'inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-semibold text-text-muted transition-colors hover:bg-surface-hover/60 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40';

  const heldConditions = conditions.active.filter(condition => condition.entityId === entity.id);
  const summaryParts = [
    levels && <span key="level" data-tooltip={`Level ${progress.level}`} className="inline-flex items-center gap-1 whitespace-nowrap font-semibold tabular-nums text-text-primary"><ChevronsUp aria-hidden="true" className="h-3.5 w-3.5 text-text-muted" />{progress.level}</span>,
    ...resources.map(resource => {
      const full = resource.current >= resource.maximum;
      // A resource below its maximum is what the reader needs to notice; full ones step back.
      return (
        <span key={resource.definitionId} data-tooltip={`${resource.name} ${format(resource.current)} / ${format(resource.maximum)}`} className={`inline-flex items-center gap-1.5 whitespace-nowrap ${full ? 'text-text-subtle' : 'font-medium text-text-primary'}`}>
          <span aria-hidden="true" className="h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-surface-hover/70">
            <span className="block h-full rounded-full" style={{ width: `${percent(resource.current, resource.minimum, resource.maximum)}%`, backgroundColor: resource.color }} />
          </span>
          <span className="tabular-nums">{format(resource.current)}</span>
        </span>
      );
    })
  ].filter(Boolean);
  const summary = (
    <div className="flex min-w-0 flex-nowrap items-center gap-x-3.5 overflow-hidden border-t border-border-subtle px-4 py-2.5 text-[0.8125rem]">
      {summaryParts}
      {heldConditions.length > 0 && <ConditionChips held={heldConditions} readOnly />}
      {pending.length > 0 && (
        <button type="button" onClick={() => toggleOpen(true)} className="ml-auto inline-flex h-6 shrink-0 items-center rounded-full bg-status-warning/12 px-2.5 text-xs font-semibold text-status-warning transition-colors hover:bg-status-warning/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
          {pending.length} to approve
        </button>
      )}
      {!summaryParts.length && !heldConditions.length && !pending.length && <span className="text-text-subtle">Nothing to show yet</span>}
    </div>
  );

  return (
    <>
    <CollapsibleSection
      icon={Activity}
      toneClass="text-text-primary"
      title="Roleplay state"
      description={editing ? 'Editing' : throughLabel}
      open={open || editing}
      onToggle={toggleOpen}
      summary={summary}
      surfaceClassName="ws-card border-border-default bg-surface-panel-muted/60 backdrop-blur-md"
      actions={!editing && (
        <>
          <button type="button" onClick={openHistory} className={headerButton}><History className="h-3.5 w-3.5" aria-hidden="true" />History</button>
          <button type="button" onClick={startEdit} aria-label="Edit Roleplay state" className={headerButton}><Pencil className="h-3.5 w-3.5" aria-hidden="true" />Edit</button>
        </>
      )}
    >

      <div className="flex flex-col gap-4 border-t border-border-subtle p-4">
        {levels && (
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-card border border-border-default bg-surface-hover/30" data-tooltip="Level">
              {editing
                ? <SheetNumber ariaLabel="Level" value={draft.level} min={1} className="h-9 w-10 !px-0 !text-center text-lg font-bold" onChange={value => setDraft(current => ({ ...current, level: value }))} />
                : <span className="text-[1.375rem] font-bold leading-none tabular-nums text-text-primary">{progress.level}</span>}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[0.8125rem]">
                <span className="min-w-0 flex-1 truncate text-text-secondary">Level {editing ? draft.level : progress.level}</span>
                {editing
                  ? <SheetNumber ariaLabel="XP" value={draft.xp} min={0} className="h-7 w-20 text-[0.8125rem]" onChange={value => setDraft(current => ({ ...current, xp: value }))} />
                  : <span className="whitespace-nowrap tabular-nums text-text-primary">{format(progress.xp)}</span>}
                <span className="whitespace-nowrap text-xs tabular-nums text-text-subtle">/ {progress.goal ? format(progress.goal) : '—'} XP</span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-hover/70"><div className="h-full rounded-full bg-accent" style={{ width: `${progress.goal ? percent(progress.xp, 0, progress.goal) : 100}%` }} /></div>
              <span className="mt-1 block whitespace-nowrap text-xs tabular-nums text-text-subtle">{progress.goal ? `${format(Math.max(0, progress.goal - progress.xp))} to level ${progress.level + 1}` : 'Highest level'}</span>
            </div>
          </div>
        )}

        {levels && progress.attributes.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className={`grid gap-1.5 ${progress.attributes.length <= 4 ? 'grid-cols-4' : 'grid-cols-4 sm:grid-cols-8'}`}>
              {(showAllTraits || editing ? progress.attributes : progress.attributes.slice(0, TRAITS_SHOWN)).map(attribute => {
                const waiting = pendingByTrait.get(attribute.traitId);
                const tip = attribute.bonus
                  ? `${attribute.name}: base ${attribute.base}, ${attribute.bonus > 0 ? '+' : '−'}${Math.abs(attribute.bonus)} from ${attribute.bonusFromName}`
                  : `${attribute.name}: base ${attribute.base}`;
                return (
                  <div key={attribute.traitId} data-tooltip={tip} className={`flex min-w-0 flex-col items-center gap-0.5 rounded-control border px-1 py-1.5 ${waiting ? 'border-status-warning/45 bg-status-warning/[0.05]' : 'border-border-subtle bg-surface-canvas/40'}`}>
                    <span className="max-w-full truncate text-[0.625rem] font-semibold uppercase tracking-wider text-text-subtle">{abbreviate(attribute.name)}</span>
                    {editing
                      ? <SheetNumber ariaLabel={attribute.name} value={draft.attributes[attribute.traitId]} min={attribute.minimum} max={attribute.maximum} className="h-7 w-11 !px-0 !text-center text-[0.9375rem] font-bold" onChange={value => setPart('attributes', attribute.traitId, value)} />
                      : (
                        <span className="relative text-[0.9375rem] font-bold leading-6 tabular-nums text-text-primary">
                          {waiting ? waiting.nextValue : attribute.value}
                          {(waiting || attribute.bonus) ? <sup className={`absolute left-full top-0 ml-px text-[0.5625rem] font-semibold ${waiting ? 'text-status-warning' : 'text-entity-race'}`}>{waiting ? 'new' : `${attribute.bonus > 0 ? '+' : '−'}${Math.abs(attribute.bonus)}`}</sup> : null}
                        </span>
                      )}
                  </div>
                );
              })}
            </div>
            {!editing && progress.attributes.length > TRAITS_SHOWN && (
              <button type="button" onClick={() => setShowAllTraits(value => !value)} className="self-start whitespace-nowrap text-xs font-medium text-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
                {showAllTraits ? 'Show fewer' : `Show ${progress.attributes.length - TRAITS_SHOWN} more attributes`}
              </button>
            )}
          </div>
        )}

        {resources.length > 0 && (
          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
            {resources.map(resource => {
              const parts = resource.parts;
              const adjustment = editing ? Number(draft.adjustments[resource.definitionId]) || 0 : parts.adjustment;
              const level = editing && levels ? Number(draft.level) || 1 : parts.level;
              const maximum = editing
                ? Math.max(resource.minimum, parts.base + parts.growth * (levels ? level - 1 : parts.level - 1) + adjustment)
                : resource.maximum;
              const current = editing ? Math.min(Number(draft.resources[resource.definitionId]), maximum) : resource.current;
              const waiting = pending.find(change => change.area === 'resource' && change.definitionId === resource.definitionId && change.maximumDelta);
              return (
                <div key={resource.definitionId} className="flex flex-col gap-2 rounded-control border border-border-subtle bg-surface-canvas/40 p-3">
                  <div className="flex items-center gap-2">
                    <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border" style={{ color: resource.color, borderColor: `color-mix(in srgb, ${resource.color} 35%, transparent)`, backgroundColor: `color-mix(in srgb, ${resource.color} 13%, transparent)` }}><Gauge className="h-3.5 w-3.5" /></span>
                    <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-semibold text-text-primary">{resource.name}</span>
                    {editing
                      ? <SheetNumber ariaLabel={`${resource.name} current value`} value={draft.resources[resource.definitionId]} min={resource.minimum} max={maximum} integer={false} className="h-8 w-16 text-[0.8125rem]" onChange={value => setPart('resources', resource.definitionId, value)} />
                      : <span className="text-[0.9375rem] font-bold tabular-nums text-text-primary">{format(resource.current)}</span>}
                    <span className="shrink-0 text-xs tabular-nums text-text-subtle">/ {format(maximum)}{waiting && !editing && <span className="ml-1 text-status-warning">→ {format(maximum + waiting.maximumDelta)}</span>}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-surface-hover/70" role="progressbar" aria-label={resource.name} aria-valuemin={resource.minimum} aria-valuemax={maximum} aria-valuenow={current}>
                    <div className="h-full rounded-full transition-[width]" style={{ width: `${percent(current, resource.minimum, maximum)}%`, backgroundColor: resource.color }} />
                  </div>
                  <div className={`flex min-h-6 items-center gap-x-1.5 gap-y-1 text-xs text-text-subtle ${editing ? 'flex-wrap' : 'min-w-0 flex-nowrap overflow-hidden'}`}>
                    {editing ? (
                      <>
                        <label className="flex items-center gap-2">
                          Adjustment
                          <NumberInput aria-label={`${resource.name} adjustment`} nullable placeholder="+0" integer={false} className={`${numberField} h-7 w-20 text-xs`} value={draft.adjustments[resource.definitionId] === '' ? null : draft.adjustments[resource.definitionId]} onChange={value => setPart('adjustments', resource.definitionId, value ?? '')} />
                        </label>
                        {adjustment !== parts.adjustment && (
                          <ReasonInput className="order-last mt-1 w-full" label={`Why ${resource.name} changed`} value={draft.reasons[resource.definitionId]} onChange={value => setPart('reasons', resource.definitionId, value)} />
                        )}
                        <button type="button" disabled={current >= maximum} onClick={() => setPart('resources', resource.definitionId, maximum)} className="ml-auto inline-flex min-h-5 items-center gap-1 rounded-md px-1.5 -mr-1.5 text-xs font-semibold text-text-muted transition-colors hover:bg-surface-hover/60 hover:text-text-primary disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"><RotateCcw className="h-3 w-3" aria-hidden="true" />Refill</button>
                      </>
                    ) : (
                      <MaximumParts resource={resource} levels={progress?.mode === 'levels'} entities={entities} onOpen={onOpen} workspaceId={workspaceId} entityId={entity.id} api={api} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {editing && (
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-text-subtle">{resources.length ? 'The maximum follows the level, the race and the adjustment.' : 'The number you type is the number kept.'}</span>
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
            <Button size="sm" icon={Check} loading={saving} onClick={save}>Save</Button>
          </div>
        )}

        {!editing && pending.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="divide-y divide-status-warning/15 overflow-hidden rounded-control border border-status-warning/25 bg-status-warning/[0.04]">
            {pending.map(change => (
              <div key={change.id} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-[0.8125rem] font-semibold text-text-primary">
                    {describePending(change)}
                    {change.area === 'resource' && change.maximumDelta ? <span className="rounded-full bg-status-warning/12 px-2 py-0.5 text-xs font-semibold text-status-warning">Lasting</span> : null}
                  </span>
                  {change.reason && <span className="block text-xs leading-relaxed text-text-muted">{change.reason}</span>}
                </div>
                <Button variant="subtle" size="sm" onClick={() => resolve(change, 'rejected')}>Reject</Button>
                <Button variant="ghost" size="sm" icon={Check} onClick={() => resolve(change, 'approved')}>Approve</Button>
              </div>
            ))}
            </div>
            <p className="text-xs text-text-subtle">The same change waits in Narrative State. With Automatic it applies at once and shows in History.</p>
          </div>
        )}

        {!editing && conditions.enabled && (heldConditions.length > 0 || conditions.catalog.length > 0) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-[0.8125rem] font-semibold text-text-muted">Conditions</span>
            <ConditionChips held={heldConditions} catalog={conditions.catalog} onAdd={id => setCondition(id, true)} onRemove={id => setCondition(id, false)} />
          </div>
        )}
      </div>
    </CollapsibleSection>
    {history && (
      <Modal title={`${entity.canonicalName}: history`} icon={History} iconClassName="text-text-secondary" onClose={() => setHistory(null)} size="xl">
        <div className="max-h-[70vh] overflow-y-auto px-5 py-4 custom-scrollbar">
          <HistoryList entries={history} colors={colors} />
        </div>
      </Modal>
    )}
    </>
  );
}

// Where a maximum comes from, in one line; the adjustments open into the whole sum.
function MaximumParts({ resource, levels, entities, onOpen, workspaceId, entityId, api }) {
  const parts = resource.parts;
  const anchorRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState(null);
  const group = parts.groupId ? entities.find(item => item.id === parts.groupId) : null;
  const signed = value => `${value < 0 ? '−' : '+'}${format(Math.abs(value))}`;
  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next || entries) return;
    const result = await api.getRoleplayEntityHistory?.(workspaceId, entityId, 200);
    setEntries((result?.success ? result.history || [] : [])
      .filter(entry => entry.area === 'resource' && entry.refId === resource.definitionId && entry.maximumDelta && entry.status === 'applied'));
  };
  const groupChip = group && (
    <button type="button" onClick={() => onOpen?.(group.id)} className="inline-flex min-h-5 min-w-0 max-w-[10rem] shrink items-center gap-1.5 whitespace-nowrap rounded-full border border-border-subtle bg-surface-hover/35 px-2 text-xs font-medium text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta(group.type).dot || 'bg-text-subtle'}`} /><span className="truncate">{group.canonicalName}</span>
    </button>
  );
  return (
    <>
      {parts.baseFromGroup && groupChip ? <>{groupChip}<span className="tabular-nums">{format(parts.base)}</span></> : <span className="tabular-nums">{format(parts.base)} base</span>}
      {levels && parts.levelBonus !== 0 && <><span aria-hidden="true">·</span><span className="whitespace-nowrap tabular-nums" data-tooltip={`From level ${parts.level}`}>{signed(parts.levelBonus)}</span></>}
      {parts.adjustment !== 0 && (
        <>
          <span aria-hidden="true">·</span>
          <button ref={anchorRef} type="button" aria-expanded={open} onClick={toggle} className="rounded-sm font-semibold tabular-nums text-text-secondary underline decoration-dotted underline-offset-2 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
            {signed(parts.adjustment)}
          </button>
          <Popover anchorRef={anchorRef} open={open} onClose={() => setOpen(false)} matchAnchorWidth={false} maxHeight={320} className="w-80 border-border-default bg-surface-panel-muted p-3.5 shadow-black/60">
            <div className="flex flex-col gap-1.5 text-[0.8125rem]">
              <Row label={parts.baseFromGroup && group ? `Base, from ${group.canonicalName}` : 'Base'} value={format(parts.base)} />
              {levels && parts.level > 1 && parts.growth !== 0 && <Row label={<>Level {parts.level} <span className="text-text-subtle">· {signed(parts.growth)} for each of {parts.level - 1}</span></>} value={signed(parts.levelBonus)} />}
              <Row label="Adjustments" value={signed(parts.adjustment)} />
              {(entries || []).map(entry => (
                <Row key={entry.id} indent tooltip={entry.reason} label={<>{entry.reason || (entry.source === 'manual' ? 'Changed by hand' : 'Changed')}{entry.turnNumber ? <span className="text-text-subtle"> · turn {entry.turnNumber}</span> : null}</>} value={signed(entry.maximumDelta)} />
              ))}
              <div className="my-0.5 border-t border-border-subtle" />
              <Row strong label="Maximum" value={format(resource.maximum)} />
            </div>
          </Popover>
        </>
      )}
    </>
  );
}

function Row({ label, value, indent = false, strong = false, tooltip }) {
  return (
    <div className={`flex items-baseline gap-3 ${indent ? 'pl-4 text-text-muted' : 'text-text-secondary'}`}>
      <span className={`min-w-0 flex-1 ${indent ? 'truncate' : ''} ${strong ? 'font-semibold text-text-primary' : ''}`} data-tooltip={tooltip && tooltip.length > 40 ? tooltip : undefined}>{label}</span>
      <span className={`tabular-nums ${strong ? 'font-semibold text-text-primary' : ''}`}>{value}</span>
    </div>
  );
}

function describePending(change) {
  if (change.area === 'resource') {
    if (change.maximumDelta && !(change.delta ?? change.nextValue - change.previousValue)) {
      return `${change.definitionName || 'Resource'} maximum ${change.maximumDelta > 0 ? '+' : '−'}${format(Math.abs(change.maximumDelta))}`;
    }
    const delta = change.delta ?? change.nextValue - change.previousValue;
    return `${change.definitionName || 'Resource'} ${delta > 0 ? '+' : '−'}${format(Math.abs(delta))}`;
  }
  if (change.kind === 'xp') return `XP ${change.delta > 0 ? '+' : '−'}${format(Math.abs(change.delta))}`;
  return `${change.traitName || 'Attribute'} ${change.previousValue} → ${change.nextValue}`;
}

// A race, or a species of creature, can give its members their own base and growth for each
// resource, and attribute bonuses. Changing them moves every member; their adjustments stay.
export function RaceRoleplayDefaults({ workspaceId, race, api, showToast }) {
  const targetType = race.type === 'Races' ? 'race' : 'species';
  const [definitions, setDefinitions] = useState([]);
  const [values, setValues] = useState({});
  const [mode, setMode] = useState('off');
  const [members, setMembers] = useState(0);
  const [traits, setTraits] = useState([]);
  const [traitValues, setTraitValues] = useState({});
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({});
  const [traitDraft, setTraitDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    const [result, raceProgress] = await Promise.all([
      api.getRoleplayConfiguration?.(workspaceId).catch(() => null),
      api.getRoleplayRaceProgress?.(workspaceId, race.id).catch(() => null)
    ]);
    if (!result?.success) return;
    const enabled = (result.definitions || []).filter(definition => definition.enabled !== false);
    setDefinitions(enabled);
    setValues(Object.fromEntries((result.assignments || [])
      .filter(item => item.targetType === targetType && item.targetId === race.id)
      .map(item => [item.definitionId, { base: item.base, growth: item.growth }])));
    // Member counts come with each resource's holders; a race listed under none has no count here.
    const holders = await Promise.all(enabled.map(definition => api.listRoleplayResourceHolders?.(workspaceId, definition.id).catch(() => null)));
    setMembers(Math.max(0, ...holders.map(result => result?.groups?.find(group => group.targetId === race.id)?.members ?? 0)));
    setMode(result.progression?.mode || 'off');
    setTraits(result.traits || []);
    setTraitValues(raceProgress?.success ? raceProgress.values || {} : {});
  }, [api, race.id, targetType, workspaceId]);
  useEffect(() => { load(); }, [load]);
  const levels = mode === 'levels';
  const showTraits = mode !== 'off' && traits.length > 0;
  if (!definitions.length && !showTraits) return null;

  const has = definition => definition.scope !== 'chosen' || Boolean(values[definition.id]);
  const startEdit = () => {
    setDraft(Object.fromEntries(definitions.map(definition => [definition.id, {
      has: has(definition), base: values[definition.id]?.base ?? '', growth: values[definition.id]?.growth ?? ''
    }])));
    setTraitDraft(Object.fromEntries(traits.map(trait => [trait.id, traitValues[trait.id] ?? ''])));
    setEditing(true);
  };
  const save = async () => {
    setSaving(true);
    try {
      for (const definition of definitions) {
        const entry = draft[definition.id] || {};
        const stored = values[definition.id];
        const target = { workspaceId, definitionId: definition.id, targetType, targetId: race.id };
        const base = entry.base === '' ? null : Number(entry.base);
        const growth = entry.growth === '' ? null : Number(entry.growth);
        let result = { success: true };
        if (definition.scope === 'chosen' && !entry.has) {
          if (stored) result = await api.removeRoleplayResourceValue(target);
        } else if (stored?.base !== base || stored?.growth !== growth || (definition.scope === 'chosen' && !stored)) {
          result = await api.setRoleplayResourceValue({ ...target, value: { base, growth } });
        }
        if (!result?.success) throw new Error(result?.error || `Could not save ${definition.name}.`);
      }
      for (const trait of traits) {
        const next = traitDraft[trait.id];
        const current = traitValues[trait.id];
        if ((next === '' ? undefined : Number(next)) === current) continue;
        const result = await api.setRoleplayRaceProgress(workspaceId, race.id, trait.id, next === '' ? null : Number(next));
        if (!result?.success) throw new Error(result?.error || `Could not save ${trait.name}.`);
      }
      await load();
      setEditing(false);
      window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
    } catch (error) { showToast(error.message, 'error'); }
    finally { setSaving(false); }
  };
  const field = 'wb-input h-9 w-full rounded-md border border-border-default bg-surface-input px-2 text-right text-sm tabular-nums text-text-primary placeholder:text-text-subtle focus:border-accent/70 focus:outline-none focus:ring-2 focus:ring-accent/20';
  const signed = value => `${Number(value) < 0 ? '−' : '+'}${format(Math.abs(Number(value)))}`;
  const ownValues = Object.keys(values).length > 0 || Object.keys(traitValues).length > 0;
  const setEntry = (id, patch) => setDraft(current => ({ ...current, [id]: { ...current[id], ...patch } }));

  return (
    <section className="ws-card overflow-hidden rounded-card border border-border-default bg-surface-panel-muted/60 backdrop-blur-md">
      <header className="flex min-h-11 items-center gap-2.5 border-b border-border-subtle pl-4 pr-2">
        <Activity className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-text-primary">Roleplay state</h2>
        {editing && <span className="text-xs text-text-subtle">Editing</span>}
        <span className="flex-1" />
        {!editing && <button type="button" onClick={startEdit} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-semibold text-text-muted transition-colors hover:bg-surface-hover/60 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">{ownValues ? <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> : <Plus className="h-3.5 w-3.5" aria-hidden="true" />}{ownValues ? 'Edit' : 'Set values'}</button>}
      </header>
      <div className="flex flex-col gap-4 p-4">
        {definitions.length > 0 && (
          <div>
            <span className="text-[0.8125rem] font-semibold text-text-muted">Resources</span>
            {editing ? (
              <div className="mt-2 grid gap-2.5 sm:grid-cols-3">{definitions.map(definition => {
                const entry = draft[definition.id] || {};
                const chosen = definition.scope === 'chosen';
                return (
                  <div key={definition.id} className="flex flex-col gap-2.5 rounded-control border border-border-subtle bg-surface-canvas/40 p-3">
                    <div className="flex items-center gap-2">
                      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[0.1875rem]" style={{ backgroundColor: definition.color }} />
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary">{definition.name}</span>
                      <span className="text-xs text-text-subtle">{chosen ? 'Chosen' : 'Everyone'}</span>
                    </div>
                    {chosen && <Checkbox checked={Boolean(entry.has)} onChange={() => setEntry(definition.id, { has: !entry.has })} label="Members have it" />}
                    {(!chosen || entry.has) && (
                      <div className={`grid gap-2 ${levels ? 'grid-cols-2' : 'grid-cols-1'}`}>
                        <label className="flex flex-col gap-1 text-xs text-text-muted">
                          Base
                          <NumberInput aria-label={`${definition.name} base`} nullable integer={false} className={field} placeholder={format(definition.maximum)} value={entry.base === '' ? null : entry.base} onChange={value => setEntry(definition.id, { base: value ?? '' })} />
                        </label>
                        {levels && (
                          <label className="flex flex-col gap-1 text-xs text-text-muted">
                            Per level
                            <NumberInput aria-label={`${definition.name} growth per level`} nullable integer={false} className={field} placeholder={signed(definition.growthPerLevel || 0)} value={entry.growth === '' ? null : entry.growth} onChange={value => setEntry(definition.id, { growth: value ?? '' })} />
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}</div>
            ) : (
              <div className="mt-2 divide-y divide-border-subtle overflow-hidden rounded-card border border-border-subtle bg-surface-inset">{definitions.map(definition => {
                const value = values[definition.id];
                const own = tone => tone ? 'text-text-primary' : 'text-text-subtle';
                const base = value?.base ?? definition.maximum;
                const growth = value?.growth ?? definition.growthPerLevel ?? 0;
                const note = !value || (value.base == null && value.growth == null)
                  ? 'Uses the resource'
                  : `Resource: ${format(definition.maximum)}${levels ? `, ${signed(definition.growthPerLevel || 0)}` : ''}`;
                return (
                  <div key={definition.id} className="flex items-center gap-3 px-3.5 py-2.5">
                    <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[0.1875rem]" style={{ backgroundColor: definition.color }} />
                    <span className="w-28 shrink-0 truncate text-[0.8125rem] font-semibold text-text-secondary">{definition.name}</span>
                    <span className="min-w-0 flex-1 text-[0.8125rem]">
                      {has(definition) ? (
                        <>
                          <span className={`tabular-nums ${own(value?.base != null)}`}>{format(base)}</span><span className="text-text-subtle"> base</span>
                          {levels && (growth !== 0 || value?.growth != null) && <><span className="text-text-subtle"> · </span><span className={`tabular-nums ${own(value?.growth != null)}`}>{signed(growth)}</span><span className="text-text-subtle"> per level</span></>}
                        </>
                      ) : <span className="text-text-subtle">Members don't have it</span>}
                    </span>
                    {has(definition) && <span className="shrink-0 text-xs text-text-subtle">{note}</span>}
                  </div>
                );
              })}</div>
            )}
          </div>
        )}
        {showTraits && (
          <div>
            <span className="text-[0.8125rem] font-semibold text-text-muted">Attribute bonuses</span>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">{traits.map(trait => {
              const value = traitValues[trait.id];
              return editing ? (
                <label key={trait.id} className="flex items-center justify-between gap-2 rounded-control border border-border-subtle bg-surface-canvas/40 px-3 py-2 text-[0.8125rem] text-text-secondary">
                  <span className="truncate">{trait.name}</span>
                  <input aria-label={`${trait.name} bonus`} className={`${field} !h-8 !w-16`} type="number" placeholder="—" value={traitDraft[trait.id] ?? ''} onChange={event => setTraitDraft(current => ({ ...current, [trait.id]: event.target.value }))} />
                </label>
              ) : (
                <div key={trait.id} className={`flex items-center justify-between rounded-control border border-border-subtle bg-tint/[0.025] px-3 py-2.5 text-[0.8125rem] ${value ? 'text-text-secondary' : 'text-text-subtle'}`}>
                  <span className="truncate">{trait.name}</span>
                  {value
                    ? <b className={`font-semibold tabular-nums ${value > 0 ? 'text-status-success' : 'text-status-danger'}`}>{`${value > 0 ? '+' : '−'}${Math.abs(value)}`}</b>
                    : <span>—</span>}
                </div>
              );
            })}</div>
          </div>
        )}
        {editing ? (
          <>
            <p className="caption">Leave a field empty to use the resource's own value, shown in grey.</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)} disabled={saving}>Cancel</Button>
              <Button size="sm" icon={Check} loading={saving} onClick={save}>Save</Button>
            </div>
          </>
        ) : (
          <p className="caption">
            {levels ? 'Every member’s maximum follows these, at their own level.' : 'Every member’s maximum follows these.'}
            {members ? ` Changing them changes it for all ${members} ${members === 1 ? 'member' : 'members'}; their own adjustments stay.` : ' Their own adjustments stay.'}
          </p>
        )}
      </div>
    </section>
  );
}
