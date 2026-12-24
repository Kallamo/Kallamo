import { useRef, useState } from 'react';
import { BookOpen, Check, Clock3, Coffee, Gauge, HeartPulse, Moon, MoreHorizontal, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react';
import Button from '../../../components/ui/Button';
import ColorField from '../../../components/ui/ColorField';
import ConfirmDialog from '../../../components/ui/ConfirmDialog';
import IconButton from '../../../components/ui/IconButton';
import Modal from '../../../components/ui/Modal';
import NumberInput from '../../../components/ui/NumberInput';
import SearchableSelect from '../../../components/ui/SearchableSelect';
import SegmentedControl from '../../../components/ui/SegmentedControl';
import { Menu, MenuItem, MenuSeparator } from '../../../components/ui/Menu';
import ResizableTextarea from '../../../components/ui/ResizableTextarea';
import { ColorMark, DialogFooter, DialogLabel, DialogSection, EmptyRules, Help, RuleToken } from '../ConfigParts';
import { AiCheck, AiLane, AiPolicyPart, AiRulesPart, ProposedActions, RulesIntro } from './RulesParts';
import { effectivePolicy } from './policy-mode';

const EMPTY_CONDITION = {
  name: '', description: '', color: '#a855f7', durationMinutes: null, sleepMinutes: null, restMinutes: null,
  endsWhen: '', triggerDefinitionId: null, triggerBelowPercent: 25
};

/** How a condition ends, in a few words, for the list. */
export function describeConditionRules(condition, resourceNames = new Map()) {
  return [
    condition.triggerDefinitionId && resourceNames.has(condition.triggerDefinitionId)
      ? `while ${resourceNames.get(condition.triggerDefinitionId)} is below ${formatNumber(condition.triggerBelowPercent)}%`
      : '',
    condition.durationMinutes ? `wears off after ${formatMinutes(condition.durationMinutes)}` : '',
    condition.sleepMinutes ? `passes after ${formatMinutes(condition.sleepMinutes)} of sleep` : '',
    condition.restMinutes ? `passes after ${formatMinutes(condition.restMinutes)} of rest` : '',
    condition.endsWhen ? `ends ${condition.endsWhen}` : ''
  ].filter(Boolean).join(' · ');
}

/** How a condition starts, then each way it ends, one icon each. */
export function conditionTokens(condition, resourceNames = new Map()) {
  const resource = condition.triggerDefinitionId && resourceNames.get(condition.triggerDefinitionId);
  const ends = [condition.durationMinutes, condition.sleepMinutes, condition.restMinutes, condition.endsWhen].filter(Boolean).length;
  return [
    resource
      ? { key: 'start', icon: Gauge, text: `While ${resource} is below ${formatNumber(condition.triggerBelowPercent)}%` }
      : { key: 'start', icon: BookOpen, text: 'Starts in the story' },
    condition.durationMinutes && { key: 'time', icon: Clock3, text: `Ends after ${formatMinutes(condition.durationMinutes)}`, tooltip: 'Wears off with story time' },
    condition.sleepMinutes && { key: 'sleep', icon: Moon, text: `${ends > 1 && condition.durationMinutes ? 'or after' : 'After'} ${formatMinutes(condition.sleepMinutes)} of sleep` },
    condition.restMinutes && { key: 'rest', icon: Coffee, text: `${ends > 1 && (condition.durationMinutes || condition.sleepMinutes) ? 'or after' : 'After'} ${formatMinutes(condition.restMinutes)} of rest` },
    condition.endsWhen && { key: 'ends', icon: BookOpen, text: `${ends > 1 ? 'or when' : 'Ends when'} ${condition.endsWhen}`, tooltip: condition.endsWhen.length > 28 ? condition.endsWhen : undefined, className: 'max-w-[16rem]' }
  ].filter(Boolean);
}

export function formatMinutes(minutes) {
  const value = Math.max(0, Math.round(Number(minutes) || 0));
  const days = Math.floor(value / 1440);
  const hours = Math.floor((value % 1440) / 60);
  const rest = value % 60;
  return [days ? `${days} d` : '', hours ? `${hours} h` : '', rest ? `${rest} min` : ''].filter(Boolean).join(' ') || '0 min';
}

function formatNumber(value) {
  return Number.isFinite(Number(value)) ? String(Math.round(Number(value) * 10) / 10) : '';
}

/**
 * What can happen to a character for a while: bleeding, a curse, an overload. Each says what it
 * does and how it ends; the clock, sleep and a resource's line end most of them on their own.
 */
export default function ConditionsSection({ workspaceId, api, showToast, conditions, changes, definitions, names, onChanged, autoApplyAll = false, onAutoApplyAll }) {
  const [draft, setDraft] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const catalog = conditions.catalog || [];
  const resourceNames = new Map((definitions || []).map(definition => [definition.id, definition.name]));
  const proposals = new Map((changes || [])
    .filter(change => change.status === 'pending' && catalog.some(condition => condition.id === change.conditionId && condition.status === 'proposed'))
    .map(change => [change.conditionId, change]));

  const persist = async patch => {
    const result = await api.saveRoleplayConditionSettings(workspaceId, patch);
    if (!result?.success) return showToast(result?.error || 'Could not save conditions.', 'error');
    await onChanged();
  };
  const save = async condition => {
    const result = await api.saveRoleplayCondition(workspaceId, condition);
    if (!result?.success) return showToast(result?.error || 'Could not save the condition.', 'error');
    setDraft(null);
    await onChanged();
  };
  const remove = async condition => {
    const result = await api.deleteRoleplayCondition(workspaceId, condition.id);
    setDeleting(null);
    if (!result?.success) return showToast(result?.error || 'Could not delete it.', 'error');
    await onChanged();
  };
  const resolve = async (change, decision) => {
    const result = await api.resolveRoleplayConditionChange(workspaceId, change.id, decision);
    if (!result?.success) return showToast(result?.error || 'Could not resolve it.', 'error');
    await onChanged();
  };
  const holders = conditionId => (conditions.active || []).filter(condition => condition.conditionId === conditionId).length;

  const startNew = () => setDraft({ ...EMPTY_CONDITION });

  return (
    <section aria-label="Conditions">
      <RulesIntro
        title="Conditions"
        text="What can happen to a character for a while: a wound, a curse, exhaustion. Each says what it does and how it ends."
        enabled={conditions.enabled}
        onToggle={enabled => persist({ enabled })}
        action={conditions.enabled && catalog.length > 0 && <Button variant="primary" size="sm" icon={Plus} onClick={startNew}>New condition</Button>}
      />
      {!conditions.enabled ? (
        <EmptyRules icon={HeartPulse} title="Conditions are off" text="A wound, a curse or exhaustion can last a while, and the clock, sleep or a resource ends it." action={<Button variant="primary" size="sm" onClick={() => persist({ enabled: true })}>Turn on conditions</Button>} />
      ) : (
        <>
          <AiLane
            policy={effectivePolicy(conditions.updatePolicy, autoApplyAll)}
            autoApplyAll={autoApplyAll}
            onAutoApplyAll={onAutoApplyAll}
            onPolicy={updatePolicy => persist({ updatePolicy })}
            perms={[{ on: true, label: 'Starts and ends them' }, { on: conditions.aiCreates, label: 'Proposes new' }]}
            note="Clock, sleep and resources always apply"
          >
            <AiPolicyPart value={conditions.updatePolicy} autoApplyAll={autoApplyAll} onAutoApplyAll={onAutoApplyAll} onChange={updatePolicy => persist({ updatePolicy })} />
            <AiRulesPart title="The AI may">
              <AiCheck checked={conditions.aiCreates} onChange={aiCreates => persist({ aiCreates })} label="Propose new conditions" help="When the story gives someone a lasting condition nothing here covers. Always waits for your review." />
              <Help>A condition tied to a resource, and one the clock or sleep ends, always applies on its own.</Help>
            </AiRulesPart>
          </AiLane>
          {catalog.length ? (
            <div className="grid gap-3 md:grid-cols-2">
              {catalog.map(condition => (
                <ConditionTile
                  key={condition.id}
                  condition={condition}
                  resourceNames={resourceNames}
                  holders={holders(condition.id)}
                  proposal={proposals.get(condition.id)}
                  proposedFor={names.get(proposals.get(condition.id)?.entityId)}
                  onEdit={() => setDraft(condition)}
                  onDelete={() => setDeleting(condition)}
                  onResolve={resolve}
                />
              ))}
            </div>
          ) : (
            <EmptyRules icon={HeartPulse} title="No conditions yet" text="Bleeding, Exhausted, Cursed: anything that stays with a character for a while." action={<Button variant="primary" size="sm" icon={Plus} onClick={startNew}>New condition</Button>} />
          )}
        </>
      )}

      {draft && <ConditionModal initial={draft} definitions={definitions || []} onCancel={() => setDraft(null)} onSave={save} />}
      {deleting && (
        <ConfirmDialog
          tone="danger"
          title={`Delete ${deleting.name}?`}
          message={`Everyone who has ${deleting.name} loses it.`}
          actions={[
            { label: 'Cancel', variant: 'ghost', onClick: () => setDeleting(null) },
            { label: 'Delete', variant: 'danger', autoFocus: true, onClick: () => remove(deleting) }
          ]}
          onClose={() => setDeleting(null)}
        />
      )}
    </section>
  );
}

function ConditionTile({ condition, resourceNames, holders, proposal, proposedFor, onEdit, onDelete, onResolve }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const anchorRef = useRef(null);
  const proposed = condition.status === 'proposed' && proposal;
  const text = proposed ? [proposal.reason, condition.description].filter(Boolean).join(' ') : condition.description;
  const tokens = conditionTokens(condition, resourceNames);
  return (
    <article className={`flex min-w-0 flex-col gap-2.5 rounded-card border py-3.5 pl-4 pr-2.5 ${proposed ? 'border-status-warning/35 bg-status-warning/[0.04]' : 'border-border-subtle bg-surface-tile'}`}>
      <div className="flex min-w-0 items-center gap-2.5">
        <ColorMark icon={HeartPulse} color={condition.color} size="h-8 w-8" />
        <span className="min-w-0 flex-1 truncate text-[0.9375rem] font-semibold text-text-primary">{condition.name}</span>
        {holders > 0 && <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-text-muted">{holders} {holders === 1 ? 'has it' : 'have it'}</span>}
        {!proposed && (
          <>
            <IconButton ref={anchorRef} icon={MoreHorizontal} size="sm" label={`${condition.name} actions`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(value => !value)} />
            <Menu anchorRef={anchorRef} open={menuOpen} onClose={() => setMenuOpen(false)} label={`${condition.name} actions`} className="w-48">
              <MenuItem icon={Pencil} label="Edit" onSelect={() => { setMenuOpen(false); onEdit(); }} />
              <MenuSeparator />
              <MenuItem icon={Trash2} label="Delete" danger onSelect={() => { setMenuOpen(false); onDelete(); }} />
            </Menu>
          </>
        )}
      </div>
      <p className={`mr-1.5 line-clamp-2 text-[0.8125rem] leading-relaxed ${text ? 'text-text-muted' : 'text-text-subtle'}`} data-tooltip={text && text.length > 110 ? text : undefined}>
        {text || 'Nothing for the narrator yet. Edit it to say what it does.'}
      </p>
      {!proposed && tokens.length > 0 && (
        <div className="mr-1.5 flex flex-wrap gap-1.5">
          {tokens.map(token => <RuleToken key={token.key} icon={token.icon} tooltip={token.tooltip} className={token.className}>{token.text}</RuleToken>)}
        </div>
      )}
      {proposed && <div className="mr-1.5"><ProposedActions label={proposedFor ? `Proposed for ${proposedFor}` : 'Proposed'} onDismiss={() => onResolve(proposal, 'rejected')} onKeep={() => onResolve(proposal, 'approved')} /></div>}
    </article>
  );
}

// Hours in the form, minutes in storage: an hour and a half is 1.5.
const toHours = minutes => (minutes ? Math.round((Number(minutes) / 60) * 100) / 100 : '');
const toMinutes = hours => (hours === '' || hours === null || hours === undefined || !(Number(hours) > 0) ? null : Math.round(Number(hours) * 60));

function ConditionModal({ initial, definitions, onCancel, onSave }) {
  const [draft, setDraft] = useState(() => ({
    ...EMPTY_CONDITION,
    ...initial,
    durationHours: toHours(initial.durationMinutes),
    sleepHours: toHours(initial.sleepMinutes),
    restHours: toHours(initial.restMinutes)
  }));
  // How it starts is a choice, not two boxes: a resource line starts and ends it by itself.
  const [startsFrom, setStartsFrom] = useState(initial.triggerDefinitionId ? 'resource' : 'story');
  const [saving, setSaving] = useState(false);
  const set = patch => setDraft(current => ({ ...current, ...patch }));
  const fromResource = startsFrom === 'resource';
  const resourceMissing = fromResource && !draft.triggerDefinitionId;
  const hint = !draft.name?.trim() ? 'Name it to save.' : resourceMissing ? 'Choose the resource it follows.' : '';
  const submit = async event => {
    event.preventDefault();
    if (hint) return;
    setSaving(true);
    try {
      const { durationHours, sleepHours, restHours, ...condition } = draft;
      await onSave({
        ...condition,
        durationMinutes: toMinutes(durationHours),
        sleepMinutes: toMinutes(sleepHours),
        restMinutes: toMinutes(restHours),
        triggerDefinitionId: fromResource ? draft.triggerDefinitionId : null,
        triggerBelowPercent: fromResource ? Number(draft.triggerBelowPercent) || 0 : null
      });
    } finally {
      setSaving(false);
    }
  };
  const [ends, setEnds] = useState(() => new Set([initial.sleepMinutes ? 'sleep' : null, initial.restMinutes ? 'rest' : null].filter(Boolean)));
  const addEnd = key => setEnds(current => new Set([...current, key]));
  const dropEnd = key => {
    setEnds(current => { const next = new Set(current); next.delete(key); return next; });
    set(key === 'sleep' ? { sleepHours: '' } : { restHours: '' });
  };
  const hasOtherEnds = Boolean(draft.durationHours || draft.sleepHours || draft.restHours || draft.endsWhen);
  const resourceOptions = definitions.map(definition => ({ id: definition.id, label: definition.name }));
  const trigger = definitions.find(definition => definition.id === draft.triggerDefinitionId);
  return (
    <Modal title={initial.id ? `Edit ${initial.name}` : 'New condition'} subtitle="Something that lasts a while" icon={HeartPulse} iconClassName="text-text-secondary" onClose={() => { if (!saving) onCancel(); }} size="xl">
      <form onSubmit={submit} className="flex max-h-[min(80vh,52rem)] flex-col">
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-6 py-5 custom-scrollbar">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
            <div className="flex flex-col gap-1.5">
              <DialogLabel htmlFor="condition-name">Name</DialogLabel>
              <input id="condition-name" autoFocus className="field-input h-10 px-3 text-sm" value={draft.name || ''} onChange={event => set({ name: event.target.value })} placeholder="Bleeding" />
            </div>
            <div className="flex flex-col gap-1.5">
              <DialogLabel>Colour</DialogLabel>
              <ColorField ariaLabel="Condition colour" value={draft.color} onChange={color => set({ color })} />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <DialogLabel>What it does</DialogLabel>
            <ResizableTextarea aria-label="What it does" storageKey="rules-condition-meaning" value={draft.description || ''} onChange={event => set({ description: event.target.value })} placeholder="Loses blood with every effort; weaker and slower until the wound is closed." />
            <Help>The narrator plays this while someone has it.</Help>
          </div>

          <DialogSection icon={fromResource ? Gauge : BookOpen} title="How it starts">
            <SegmentedControl
              label="How it starts"
              value={startsFrom}
              onChange={setStartsFrom}
              className="self-start !flex-nowrap"
              options={[
                { value: 'story', label: 'When the story shows it', icon: BookOpen },
                { value: 'resource', label: 'From a resource', icon: Gauge, disabled: !definitions.length, tooltip: definitions.length ? undefined : 'This world has no resources yet' }
              ]}
            />
            {fromResource && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-text-secondary">
                  While
                  <div className="w-48"><SearchableSelect clearable={false} value={draft.triggerDefinitionId || ''} onChange={value => set({ triggerDefinitionId: value || null })} options={resourceOptions} placeholder="Choose a resource" ariaLabel="Resource" /></div>
                  is below
                  <NumberInput aria-label="Percentage" className="field-input h-10 w-20 px-3 text-right text-sm tabular-nums" value={draft.triggerBelowPercent} min={0} integer={false} onChange={triggerBelowPercent => set({ triggerBelowPercent })} />
                  % of its maximum
                </div>
                {trigger && (
                  <div aria-hidden="true" className="flex items-center gap-2.5 rounded-control bg-tint/[0.03] px-3 py-2.5">
                    <span className="w-14 shrink-0 text-xs text-text-subtle">Line</span>
                    <span className="w-20 shrink-0 truncate text-[0.8125rem] font-semibold text-text-primary">{trigger.name}</span>
                    <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-tint/[0.07]">
                      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.min(100, Math.max(0, Number(draft.triggerBelowPercent) || 0))}%`, backgroundColor: trigger.color }} />
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-text-muted">{formatNumber(Number(draft.triggerBelowPercent) || 0)}%</span>
                  </div>
                )}
                <Help>It starts by itself when the resource falls below the line, and ends when it is back above.</Help>
              </>
            )}
          </DialogSection>

          {/* A resource line ends it by itself; the other ways only show if one is already set. */}
          {(!fromResource || hasOtherEnds) && (
            <DialogSection icon={Clock3} title={fromResource ? 'Also ends' : 'How it ends'}>
              <div className="divide-y divide-border-subtle rounded-card border border-border-subtle">
                <EndRow icon={Clock3}><HoursField label="Wears off after" value={draft.durationHours} onChange={durationHours => set({ durationHours })} suffix="hours" /></EndRow>
                {ends.has('sleep') && <EndRow icon={Moon} onRemove={() => dropEnd('sleep')}><HoursField label="After" value={draft.sleepHours} onChange={sleepHours => set({ sleepHours })} suffix="hours of sleep" /></EndRow>}
                {ends.has('rest') && <EndRow icon={Coffee} onRemove={() => dropEnd('rest')}><HoursField label="After" value={draft.restHours} onChange={restHours => set({ restHours })} suffix="hours of rest" /></EndRow>}
                <EndRow icon={BookOpen}>
                  <label className="flex min-w-0 flex-1 items-center gap-2 text-[0.8125rem] text-text-secondary">
                    <span className="shrink-0">Or when</span>
                    <input className="field-input h-9 min-w-0 flex-1 px-3 text-sm" value={draft.endsWhen || ''} onChange={event => set({ endsWhen: event.target.value })} placeholder="the wound is treated" />
                  </label>
                </EndRow>
              </div>
              {(!ends.has('sleep') || !ends.has('rest')) && (
                <div className="flex flex-wrap gap-1.5">
                  {!ends.has('sleep') && <button type="button" onClick={() => addEnd('sleep')} className={ADD_TOKEN}><Plus aria-hidden="true" className="h-3 w-3" /><Moon aria-hidden="true" className="h-3 w-3" />After sleep</button>}
                  {!ends.has('rest') && <button type="button" onClick={() => addEnd('rest')} className={ADD_TOKEN}><Plus aria-hidden="true" className="h-3 w-3" /><Coffee aria-hidden="true" className="h-3 w-3" />After rest</button>}
                </div>
              )}
              <Help>Whichever comes first ends it. With none, only you or the story end it.</Help>
            </DialogSection>
          )}
        </div>
        <DialogFooter hint={hint}>
          <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" loading={saving} disabled={Boolean(hint)}>{initial.id ? 'Save' : 'Add condition'}</Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}

const ADD_TOKEN = 'inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-border-default px-2 text-xs text-text-muted hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40';

function EndRow({ icon: Icon, onRemove = null, children }) {
  return (
    <div className="flex min-h-12 items-center gap-3 py-1.5 pl-3 pr-1.5">
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-text-muted" />
      <div className="flex min-w-0 flex-1 items-center">{children}</div>
      {onRemove && <IconButton icon={X} size="sm" label="Remove" onClick={onRemove} />}
    </div>
  );
}

function HoursField({ label, value, onChange, suffix }) {
  return (
    <label className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-text-secondary">
      {label}
      <NumberInput aria-label={`${label} ${suffix}`} className="field-input h-9 w-20 px-3 text-right text-sm tabular-nums" value={value} min={0} integer={false} nullable onChange={onChange} />
      {suffix}
    </label>
  );
}
