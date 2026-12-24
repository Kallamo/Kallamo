import { useEffect, useId, useRef, useState } from 'react';
import Modal from '../../../components/ui/Modal';
import Button from '../../../components/ui/Button';
import Checkbox from '../../../components/ui/Checkbox';
import ColorField from '../../../components/ui/ColorField';
import IconButton from '../../../components/ui/IconButton';
import NumberInput from '../../../components/ui/NumberInput';
import SearchableSelect from '../../../components/ui/SearchableSelect';
import SegmentedControl from '../../../components/ui/SegmentedControl';
import { Menu, MenuItem } from '../../../components/ui/Menu';
import { ChevronDown, Clock3, Gauge, Moon, Plus, RefreshCw, Sparkles, TrendingUp, Users, X } from 'lucide-react';
import { meta } from '../../worldbuild/worldbuildConfig';
import { DialogFooter, DialogLabel, DialogSection, Help, ReasonInput, formatNumber, formatSigned } from '../ConfigParts';
import { POLICY_LABEL, POLICY_OPTIONS } from './RulesParts';
import { effectivePolicy, policySelection } from './policy-mode';
import ResizableTextarea from '../../../components/ui/ResizableTextarea';

export const EMPTY_RESOURCE = {
  name: '', key: '', description: '', color: '#dc2626', minimum: 0, maximum: 100, startsFull: true, unit: '',
  updatePolicy: 'review', enabled: true, scope: 'everyone', lowestEffect: '',
  timeRate: 0, timeDirection: 'recovers', timePeriod: 'hour', decimals: 0, sleepRate: 0, restRate: 0,
  growthPerLevel: 0, refillOnLevelUp: false, aiChangesMaximum: false, maximumRule: ''
};

const SMALL_NUMBER = 'field-input h-9 w-[4.5rem] px-2.5 text-right text-sm tabular-nums';
const blankToNull = value => (value === '' || value === null || value === undefined ? null : Number(value));

/**
 * Create or edit what a resource is and how it moves. Who holds it, with their own base and
 * adjustments, has its own dialog so this one never changes height.
 */
export default function ResourceModal({ initial, levels = false, onCancel, onSave, autoApplyAll = false, onAutoApplyAll }) {
  const [draft, setDraft] = useState(() => ({ ...EMPTY_RESOURCE, ...initial }));
  const [saving, setSaving] = useState(false);
  // A rule shows as a row to fill only once it is added, so a new resource opens short.
  const [rules, setRules] = useState(() => new Set([
    levels && Number(initial?.growthPerLevel) ? 'level' : null,
    Number(initial?.timeRate) > 0 ? 'time' : null,
    Number(initial?.sleepRate) > 0 || Number(initial?.restRate) > 0 ? 'rest' : null
  ].filter(Boolean)));
  const [policyOpen, setPolicyOpen] = useState(false);
  const policyRef = useRef(null);
  const formId = useId();
  const set = patch => setDraft(current => ({ ...current, ...patch }));
  const editing = Boolean(initial?.id);
  const storedManual = draft.updatePolicy === 'manual';
  const aiManual = storedManual && !autoApplyAll;
  const shownPolicy = effectivePolicy(draft.updatePolicy, autoApplyAll);
  const rangeValid = Number(draft.maximum) > Number(draft.minimum);
  const hint = !draft.name.trim() ? (editing ? 'Name it to save.' : 'Name it to create.') : !rangeValid ? 'The lowest value must be below the highest.' : '';

  const addRule = key => {
    setRules(current => new Set([...current, key]));
    if (key === 'time' && !(Number(draft.timeRate) > 0)) set({ timeRate: 1 });
    if (key === 'rest' && !(Number(draft.sleepRate) > 0) && !(Number(draft.restRate) > 0)) set({ sleepRate: 1 });
  };
  const dropRule = key => {
    setRules(current => { const next = new Set(current); next.delete(key); return next; });
    if (key === 'level') set({ growthPerLevel: 0, refillOnLevelUp: false });
    if (key === 'time') set({ timeRate: 0 });
    if (key === 'rest') set({ sleepRate: 0, restRate: 0 });
  };

  const submit = async event => {
    event?.preventDefault();
    if (hint) return;
    setSaving(true);
    try {
      await onSave({
        ...draft,
        timeRate: rules.has('time') ? Math.max(0, Number(draft.timeRate) || 0) : 0,
        sleepRate: rules.has('rest') ? Math.max(0, Number(draft.sleepRate) || 0) : 0,
        restRate: rules.has('rest') ? Math.max(0, Number(draft.restRate) || 0) : 0,
        growthPerLevel: rules.has('level') ? Number(draft.growthPerLevel) || 0 : 0,
        refillOnLevelUp: rules.has('level') && Boolean(draft.refillOnLevelUp),
        aiChangesMaximum: draft.aiChangesMaximum && !aiManual
      });
    } finally {
      setSaving(false);
    }
  };

  const previewName = draft.name.trim() || 'Preview';
  const ruleRows = [
    levels && { key: 'level', icon: TrendingUp, title: 'Per level', sub: 'Grows when a character levels up' },
    { key: 'time', icon: Clock3, title: 'Over time', sub: 'Story time only' },
    { key: 'rest', icon: Moon, title: 'Sleep and rest', sub: 'Given back while resting' }
  ].filter(Boolean);

  return (
    <Modal title={editing ? `Edit ${initial.name}` : 'New resource'} subtitle="A number each character carries" icon={Gauge} iconClassName="text-text-secondary" onClose={() => { if (!saving) onCancel(); }} size="xl">
      <form id={formId} onSubmit={submit} className="flex max-h-[min(82vh,56rem)] flex-col">
        <div className="flex min-h-0 flex-col gap-6 overflow-y-auto px-6 py-5 custom-scrollbar">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem_7rem]">
            <div className="flex flex-col gap-1.5">
              <DialogLabel htmlFor={`${formId}-name`}>Name</DialogLabel>
              <input id={`${formId}-name`} autoFocus className="field-input h-10 px-3 text-sm" value={draft.name} onChange={event => set({ name: event.target.value })} placeholder="Health, Mana, Sanity" />
            </div>
            <div className="flex flex-col gap-1.5">
              <DialogLabel>Colour</DialogLabel>
              <ColorField ariaLabel="Resource colour" value={draft.color} onChange={color => set({ color })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <DialogLabel htmlFor={`${formId}-unit`}>Unit</DialogLabel>
              <input id={`${formId}-unit`} className="field-input h-10 px-3 text-sm" value={draft.unit || ''} onChange={event => set({ unit: event.target.value })} placeholder="none" />
            </div>
          </div>

          <DialogSection icon={Gauge} title="Range">
            <div className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-text-secondary">
              From
              <NumberInput aria-label="Lowest" className={SMALL_NUMBER} value={draft.minimum} integer={false} onChange={minimum => set({ minimum })} />
              to
              <NumberInput aria-label={levels ? 'Maximum at level 1' : 'Maximum'} className={SMALL_NUMBER} value={draft.maximum} integer={false} onChange={maximum => set({ maximum })} />
              <span className="text-text-subtle">·</span>starts
              <SegmentedControl className="!flex-nowrap" label="A new holder starts" value={draft.startsFull ? 'full' : 'empty'} onChange={value => set({ startsFull: value === 'full' })} options={[{ value: 'full', label: 'full' }, { value: 'empty', label: 'empty' }]} />
              <span className="text-text-subtle">·</span>
              <SegmentedControl className="!flex-nowrap" label="Values" value={Number(draft.decimals) === 1 ? 'tenths' : 'whole'} onChange={value => set({ decimals: value === 'tenths' ? 1 : 0 })} options={[{ value: 'whole', label: 'whole', tooltip: 'Whole numbers' }, { value: 'tenths', label: '0.5', tooltip: 'One decimal' }]} />
            </div>
            <RangePreview color={draft.color} name={previewName} minimum={draft.minimum} maximum={draft.maximum} full={draft.startsFull} />
            {levels && <Help>The maximum is at level 1. A race or species can set its own, under Who has it.</Help>}
          </DialogSection>

          <DialogSection icon={Users} title="Who has it">
            <SegmentedControl
              className="self-start !flex-nowrap"
              label="Who has it"
              value={draft.scope === 'chosen' ? 'chosen' : 'everyone'}
              onChange={scope => set({ scope })}
              options={[{ value: 'everyone', label: 'Everyone', icon: Users }, { value: 'chosen', label: 'Only who I choose' }]}
            />
            <Help>
              {draft.scope === 'chosen'
                ? editing ? 'Who has it, with their own base or adjustment, is set from the resource\'s menu: Who has it.' : 'You choose who has it right after creating it.'
                : 'Every character and specific being. A race or species can still set its own base, under Who has it in the resource\'s menu.'}
            </Help>
          </DialogSection>

          <DialogSection icon={RefreshCw} title="Changes on its own">
            <div className="divide-y divide-border-subtle rounded-card border border-border-subtle">
              {ruleRows.map(row => rules.has(row.key) ? (
                <SetRow key={row.key} icon={row.icon} label={`Remove ${row.title.toLowerCase()}`} onRemove={() => dropRule(row.key)}>
                  {row.key === 'level' && (
                    <>
                      Grows
                      <NumberInput aria-label="Growth per level" className={SMALL_NUMBER} value={draft.growthPerLevel} integer={false} onChange={growthPerLevel => set({ growthPerLevel })} />
                      per level
                      <span className="ml-2"><Checkbox checked={Boolean(draft.refillOnLevelUp)} onChange={() => set({ refillOnLevelUp: !draft.refillOnLevelUp })} label="refills" /></span>
                    </>
                  )}
                  {row.key === 'time' && (
                    <>
                      <SegmentedControl className="!flex-nowrap" label="Direction" value={draft.timeDirection} onChange={timeDirection => set({ timeDirection })} options={[{ value: 'recovers', label: 'Recovers' }, { value: 'drains', label: 'Drains' }]} />
                      <NumberInput aria-label="Amount" className={SMALL_NUMBER} value={draft.timeRate} min={0} integer={false} onChange={timeRate => set({ timeRate })} />
                      <SegmentedControl className="!flex-nowrap" label="Period" value={draft.timePeriod} onChange={timePeriod => set({ timePeriod })} options={[{ value: 'hour', label: 'per hour' }, { value: 'day', label: 'per day' }]} />
                    </>
                  )}
                  {row.key === 'rest' && (
                    <>
                      Sleep gives
                      <NumberInput aria-label="Given back per hour of sleep" className={SMALL_NUMBER} value={draft.sleepRate} min={0} integer={false} onChange={sleepRate => set({ sleepRate })} />
                      rest gives
                      <NumberInput aria-label="Given back per hour of rest" className={SMALL_NUMBER} value={draft.restRate} min={0} integer={false} onChange={restRate => set({ restRate })} />
                      per hour
                    </>
                  )}
                </SetRow>
              ) : (
                <div key={row.key} className="flex min-h-12 items-center gap-3 px-3 py-2">
                  <row.icon aria-hidden="true" className="h-4 w-4 shrink-0 text-text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.8125rem] text-text-primary">{row.title}</span>
                    <span className="block truncate text-xs text-text-subtle">{row.sub}</span>
                  </span>
                  <Button type="button" variant="ghost" size="sm" icon={Plus} onClick={() => addRule(row.key)}>Add</Button>
                </div>
              ))}
            </div>
            {!levels && <Help>Growth per level shows here once Progression uses levels.</Help>}
          </DialogSection>

          <DialogSection
            icon={Sparkles}
            title="For the AI"
            aside={(
              <>
                <Button ref={policyRef} type="button" variant="subtle" size="sm" aria-haspopup="menu" aria-expanded={policyOpen} onClick={() => setPolicyOpen(value => !value)}>
                  AI: {POLICY_LABEL[shownPolicy]}<ChevronDown aria-hidden="true" className="ml-1 h-3.5 w-3.5" />
                </Button>
                <Menu anchorRef={policyRef} open={policyOpen} onClose={() => setPolicyOpen(false)} label="How the AI changes it" className="w-56">
                  {POLICY_OPTIONS.map(option => <MenuItem key={option.value} label={option.label} checked={shownPolicy === option.value} onSelect={async () => {
                    setPolicyOpen(false);
                    const selection = policySelection(draft.updatePolicy, autoApplyAll, option.value);
                    if (selection.autoApplyAll) await onAutoApplyAll?.(true);
                    else {
                      if (autoApplyAll) await onAutoApplyAll?.(false);
                      set({ updatePolicy: selection.storedPolicy });
                    }
                  }} />)}
                </Menu>
              </>
            )}
          >
            <div className="flex flex-col gap-1.5">
              <DialogLabel htmlFor={`${formId}-meaning`}>What it means</DialogLabel>
              <ResizableTextarea id={`${formId}-meaning`} storageKey="rules-resource-meaning" value={draft.description || ''} onChange={event => set({ description: event.target.value })} placeholder="What makes it go down, and what brings it back." />
            </div>
            <div className="flex flex-col gap-1.5">
              <DialogLabel htmlFor={`${formId}-lowest`}>At the lowest</DialogLabel>
              <input id={`${formId}-lowest`} className="field-input h-10 px-3 text-sm" value={draft.lowestEffect || ''} onChange={event => set({ lowestEffect: event.target.value })} placeholder="Unconscious. Cannot act until someone helps." />
            </div>
            {shownPolicy === 'manual' ? (
              <Help>Manual keeps the AI away from it. You change it on the sheet.</Help>
            ) : (
              <div className="flex flex-col gap-2.5 rounded-card border border-border-subtle bg-tint/[0.02] p-3">
                <div>
                  <Checkbox checked={Boolean(draft.aiChangesMaximum)} onChange={() => set({ aiChangesMaximum: !draft.aiChangesMaximum })} label="The AI can change the maximum" />
                  <Help className="pl-8">For lasting change. Each one waits for your review, even with Automatic.</Help>
                </div>
                {draft.aiChangesMaximum && (
                  <div className="flex flex-col gap-1.5 pl-8">
                    <DialogLabel htmlFor={`${formId}-maximum-rule`}>When the maximum changes</DialogLabel>
                    <ResizableTextarea id={`${formId}-maximum-rule`} storageKey="rules-resource-maximum-rule" value={draft.maximumRule || ''} onChange={event => set({ maximumRule: event.target.value })} placeholder="Only after long training or a lasting change to the body. Between +5 and +20 each time." />
                  </div>
                )}
              </div>
            )}
          </DialogSection>
        </div>
        <DialogFooter hint={hint}>
          <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" loading={saving} disabled={Boolean(hint)}>{editing ? 'Save' : 'Create resource'}</Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}

function SetRow({ icon: Icon, label, onRemove, children }) {
  return (
    <div className="flex min-h-12 items-center gap-2.5 py-1.5 pl-3 pr-1.5">
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-text-muted" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[0.8125rem] text-text-secondary">{children}</div>
      <IconButton icon={X} size="sm" label={label} onClick={onRemove} />
    </div>
  );
}

function RangePreview({ color, name, minimum, maximum, full }) {
  const value = full ? Number(maximum) || 0 : Number(minimum) || 0;
  const span = (Number(maximum) || 0) - (Number(minimum) || 0);
  const percent = span > 0 ? Math.round(((value - (Number(minimum) || 0)) / span) * 100) : 0;
  return (
    <div aria-hidden="true" className="flex items-center gap-3 rounded-control bg-tint/[0.03] px-3 py-2.5">
      <span className="w-14 shrink-0 text-xs text-text-subtle">Preview</span>
      <span className="w-20 shrink-0 truncate text-[0.8125rem] font-semibold text-text-primary">{name}</span>
      <span className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-tint/[0.07]">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(0, Math.min(100, percent))}%`, backgroundColor: color }} />
      </span>
      <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-text-muted">{formatNumber(value)} / {formatNumber(Number(maximum) || 0)}</span>
    </div>
  );
}

/**
 * Who holds one resource: everyone or only who is chosen, each race or species with its own
 * base and growth, and each character's adjustment. Saved on its own, apart from the rules.
 */
export function HoldersModal({ definition, levels = false, workspaceId, api, groups, onCancel, onSave }) {
  const [scope, setScope] = useState(definition.scope === 'chosen' ? 'chosen' : 'everyone');
  const [holders, setHolders] = useState({ original: { groups: [], characters: [] }, groups: [], characters: [] });
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    api.listRoleplayResourceHolders(workspaceId, definition.id).then(result => {
      if (!live) return;
      setLoaded(true);
      if (!result?.success) return;
      const next = {
        groups: result.groups.map(group => ({ ...group, base: group.base ?? '', growth: group.growth ?? '' })),
        characters: result.characters.map(character => ({ ...character, adjustment: character.adjustment || '' }))
      };
      setHolders({ original: next, ...next });
    });
    return () => { live = false; };
  }, [api, workspaceId, definition.id]);

  const groupsValid = holders.groups.every(group => group.base === '' || Number(group.base) > Number(definition.minimum));
  const hint = !loaded ? 'Loading who has it.' : !groupsValid ? `A race or species base must be above ${formatNumber(definition.minimum)}.` : '';
  const submit = async event => {
    event.preventDefault();
    if (hint) return;
    setSaving(true);
    try { await onSave({ ...definition, scope }, changedHolders(holders)); } finally { setSaving(false); }
  };

  return (
    <Modal title={`Who has ${definition.name}`} subtitle={scope === 'chosen' ? 'Only who you choose' : 'Everyone, with their own values where set'} icon={Users} iconClassName="text-text-secondary" onClose={() => { if (!saving) onCancel(); }} size="xl">
      <form onSubmit={submit} className="flex max-h-[min(82vh,52rem)] flex-col">
        <div className="flex min-h-0 flex-col gap-6 overflow-y-auto px-6 py-5 custom-scrollbar">
          <DialogSection icon={Users} title="Who has it">
            <SegmentedControl className="self-start !flex-nowrap" label="Who has it" value={scope} onChange={setScope} options={[{ value: 'everyone', label: 'Everyone', icon: Users }, { value: 'chosen', label: 'Only who I choose' }]} />
            <Help>
              {scope === 'chosen'
                ? `Only the races, species and characters below. Everyone else has no ${definition.name}, and the AI is told nothing about it.`
                : 'Every character and specific being. Below, a race or species can set its own base, and a character an adjustment.'}
            </Help>
          </DialogSection>
          <HolderLists definition={definition} scope={scope} levels={levels} groups={groups} holders={holders} setHolders={setHolders} />
        </div>
        <DialogFooter hint={hint}>
          <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" loading={saving} disabled={Boolean(hint)}>Save</Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}

function HolderLists({ definition, scope, levels, groups, holders, setHolders }) {
  const [adding, setAdding] = useState(false);
  const chosen = scope === 'chosen';
  const listedGroups = new Set(holders.groups.map(group => group.targetId));
  const listedCharacters = new Set(holders.characters.map(character => character.entityId));
  const options = [
    ...[...groups.races, ...groups.species].filter(entity => !listedGroups.has(entity.id)).map(entity => ({
      id: `group:${entity.id}`, label: entity.canonicalName, group: entity.type === 'Races' ? 'Races' : 'Species', dotClassName: meta(entity.type).dot
    })),
    ...groups.actors.filter(entity => !listedCharacters.has(entity.id)).map(entity => ({
      id: `entity:${entity.id}`, label: entity.canonicalName, group: meta(entity.type).label, dotClassName: meta(entity.type).dot
    }))
  ];
  const updateGroup = (id, patch) => setHolders(current => ({ ...current, groups: current.groups.map(group => group.targetId === id ? { ...group, ...patch } : group) }));
  const updateCharacter = (id, patch) => setHolders(current => ({ ...current, characters: current.characters.map(character => character.entityId === id ? { ...character, ...patch } : character) }));
  const add = key => {
    setAdding(false);
    if (!key) return;
    const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'group') {
      const entity = [...groups.races, ...groups.species].find(item => item.id === id);
      if (entity) setHolders(current => ({ ...current, groups: [...current.groups, { targetType: entity.type === 'Races' ? 'race' : 'species', targetId: id, name: entity.canonicalName, base: '', growth: '', members: null }] }));
    } else {
      const entity = groups.actors.find(item => item.id === id);
      if (entity) setHolders(current => ({ ...current, characters: [...current.characters, { entityId: id, name: entity.canonicalName, adjustment: '', current: null, maximum: null, groupName: null, level: null }] }));
    }
  };
  const empty = !holders.groups.length && !holders.characters.length;
  const defaults = `${formatNumber(definition.maximum)}${levels ? `, ${formatSigned(Number(definition.growthPerLevel) || 0)} per level` : ''}`;

  return (
    <DialogSection icon={Gauge} title={chosen ? 'Holders' : 'Own values'} aside={<span className="text-xs tabular-nums text-text-subtle">{holders.groups.length + holders.characters.length}</span>}>
      <div className="divide-y divide-border-subtle rounded-card border border-border-subtle">
        {empty && <p className="px-3 py-3 text-xs text-text-subtle">{chosen ? `No one has ${definition.name} yet.` : 'No race, species or character has its own value.'}</p>}
        {holders.groups.map(group => (
          <div key={group.targetId} className="flex min-h-12 flex-wrap items-center gap-x-2.5 gap-y-1.5 py-1.5 pl-3 pr-1.5">
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${meta(group.targetType === 'race' ? 'Races' : 'Creatures').dot}`} />
            <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-text-primary">
              {group.name}<span className="ml-1.5 text-xs text-text-subtle">{group.targetType === 'race' ? 'race' : 'species'}{group.members != null ? `, ${group.members} ${group.members === 1 ? 'member' : 'members'}` : ''}</span>
            </span>
            <span className="text-xs text-text-subtle">Base</span>
            <NumberInput aria-label={`${group.name} base`} className={SMALL_NUMBER} value={group.base === '' ? null : group.base} nullable placeholder={formatNumber(definition.maximum)} integer={false} onChange={base => updateGroup(group.targetId, { base: base ?? '' })} />
            {levels && (
              <>
                <span className="text-xs text-text-subtle">per level</span>
                <NumberInput aria-label={`${group.name} growth per level`} className={SMALL_NUMBER} value={group.growth === '' ? null : group.growth} nullable placeholder={formatSigned(Number(definition.growthPerLevel) || 0)} integer={false} onChange={growth => updateGroup(group.targetId, { growth: growth ?? '' })} />
              </>
            )}
            <IconButton icon={X} size="sm" label={`Remove ${group.name}`} onClick={() => setHolders(current => ({ ...current, groups: current.groups.filter(item => item.targetId !== group.targetId) }))} />
          </div>
        ))}
        {holders.characters.map(character => {
          const was = holders.original.characters.find(item => item.entityId === character.entityId);
          const changed = (Number(character.adjustment) || 0) !== (Number(was?.adjustment) || 0);
          return (
            <div key={character.entityId} className="flex flex-col gap-2 py-1.5 pl-3 pr-1.5">
              <div className="flex min-h-9 flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${meta('Characters').dot}`} />
                <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-text-primary">
                  {character.name}
                  <span className="ml-1.5 text-xs tabular-nums text-text-subtle">
                    {character.maximum == null ? 'character' : `${formatNumber(character.current)} / ${formatNumber(character.maximum)}${levels && character.level != null ? ` · level ${character.level}` : ''}`}
                  </span>
                </span>
                <span className="text-xs text-text-subtle">Adjust</span>
                <NumberInput aria-label={`${character.name} adjustment`} className={SMALL_NUMBER} value={character.adjustment === '' ? null : character.adjustment} nullable placeholder="+0" integer={false} onChange={adjustment => updateCharacter(character.entityId, { adjustment: adjustment ?? '' })} />
                <IconButton icon={X} size="sm" label={`Remove ${character.name}`} onClick={() => setHolders(current => ({ ...current, characters: current.characters.filter(item => item.entityId !== character.entityId) }))} />
              </div>
              {changed && <ReasonInput label={`Why ${character.name}'s adjustment changed`} value={character.reason} onChange={reason => updateCharacter(character.entityId, { reason })} />}
            </div>
          );
        })}
        <div className="px-3 py-2">
          {adding ? (
            <SearchableSelect className="w-full sm:w-80" value="" onChange={add} onClose={() => setAdding(false)} options={options} placeholder="Choose who" searchPlaceholder="Search characters, races, species" ariaLabel="Add a holder" emptyMessage="No one left" searchInTrigger autoOpen />
          ) : (
            <button type="button" onClick={() => setAdding(true)} className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-border-default px-2.5 text-xs font-semibold text-text-muted hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />{chosen ? 'Give to a character, race or species' : 'Set a value for a character, race or species'}
            </button>
          )}
        </div>
      </div>
      <Help>Empty fields use the resource: {defaults}. {chosen ? 'Members of a race or species listed here already have it.' : ''} The same numbers show on each sheet.</Help>
    </DialogSection>
  );
}

// What the holders dialog changed, as writes the caller makes once the resource itself is saved.
function changedHolders({ original, groups, characters }) {
  const writes = [];
  const before = new Map(original.groups.map(group => [group.targetId, group]));
  for (const group of groups) {
    const was = before.get(group.targetId);
    before.delete(group.targetId);
    if (was && String(was.base) === String(group.base) && String(was.growth) === String(group.growth)) continue;
    writes.push({ targetType: group.targetType, targetId: group.targetId, value: { base: blankToNull(group.base), growth: blankToNull(group.growth) } });
  }
  for (const gone of before.values()) writes.push({ targetType: gone.targetType, targetId: gone.targetId, remove: true });
  const beforeCharacters = new Map(original.characters.map(character => [character.entityId, character]));
  for (const character of characters) {
    const was = beforeCharacters.get(character.entityId);
    beforeCharacters.delete(character.entityId);
    const maximumDelta = (Number(character.adjustment) || 0) - (Number(was?.adjustment) || 0);
    if (was && !maximumDelta) continue;
    writes.push({ targetType: 'entity', targetId: character.entityId, give: !was, maximumDelta, reason: String(character.reason || '').trim() });
  }
  for (const gone of beforeCharacters.values()) writes.push({ targetType: 'entity', targetId: gone.entityId, remove: true });
  return writes;
}
