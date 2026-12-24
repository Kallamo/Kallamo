import { useEffect, useRef, useState } from 'react';
import { ArrowUpToLine, ChevronsUp, Gamepad2, MoreHorizontal, Pencil, Plus, RefreshCw, Sprout, Trash2, TrendingUp, Users, X } from 'lucide-react';
import Button from '../../../components/ui/Button';
import Checkbox from '../../../components/ui/Checkbox';
import ConfirmDialog from '../../../components/ui/ConfirmDialog';
import IconButton from '../../../components/ui/IconButton';
import Modal from '../../../components/ui/Modal';
import NumberInput from '../../../components/ui/NumberInput';
import SearchableSelect from '../../../components/ui/SearchableSelect';
import SegmentedControl from '../../../components/ui/SegmentedControl';
import { Menu, MenuItem, MenuSeparator } from '../../../components/ui/Menu';
import { meta } from '../../worldbuild/worldbuildConfig';
import { DialogFooter, DialogLabel, EmptyRules, Help, RuleToken, formatNumber } from '../ConfigParts';
import { AiCheck, AiLane, AiPolicyPart, AiRulesPart, RulesCard, RulesIntro, POLICY_OPTIONS } from './RulesParts';
import { APPLY_EVERYTHING, effectivePolicy } from './policy-mode';
import ResizableTextarea from '../../../components/ui/ResizableTextarea';

const GROWTH_OPTIONS = [
  { value: 'same', label: 'Needs the same' },
  { value: 'add', label: 'Needs more by' },
  { value: 'multiply', label: 'Multiplies by' }
];
const grow = (first, growth, amount, steps) => {
  if (growth === 'add') return Math.max(1, Math.round(first + amount * steps));
  if (growth === 'multiply') return Math.max(1, Math.round(first * Math.pow(Math.max(1, amount), steps)));
  return Math.max(1, first);
};

function xpExample(xp) {
  const steps = [0, 1, 2].map(step => grow(xp.firstGoal, xp.growth, xp.growthAmount, step));
  return `Level 2 at ${formatNumber(steps[0])} · level 3 at ${formatNumber(steps[1])} more · level 4 at ${formatNumber(steps[2])} more. Extra XP carries over. Highest level: ${xp.maxLevel ? formatNumber(xp.maxLevel) : 'none'}.`;
}

/** How characters grow: one style per campaign, who grows, and the rules the AI follows. */
export default function ProgressionSection({ workspaceId, api, showToast, progression, traits, groups, names, onChanged, autoApplyAll = false, onAutoApplyAll }) {
  const [config, setConfigState] = useState(progression.config);
  const configRef = useRef(progression.config);
  const setConfig = next => {
    const value = typeof next === 'function' ? next(configRef.current) : next;
    configRef.current = value;
    setConfigState(value);
  };
  const [traitDraft, setTraitDraft] = useState(null);
  const [editingXp, setEditingXp] = useState(false);
  const [deletingTrait, setDeletingTrait] = useState(null);
  useEffect(() => setConfig(progression.config), [progression.config]); // eslint-disable-line react-hooks/exhaustive-deps

  const mode = progression.mode;

  const persist = async patch => {
    const result = await api.saveRoleplayProgression(workspaceId, patch);
    if (!result?.success) {
      showToast(result?.error || 'Could not save progression.', 'error');
      setConfig(progression.config);
      return;
    }
    await onChanged();
  };
  const saveConfig = async patch => {
    const next = { ...configRef.current, ...patch };
    setConfig(next);
    await persist({ config: next });
  };
  const draftXp = patch => setConfig(current => ({ ...current, xp: { ...current.xp, ...patch } }));
  const draftAttributes = patch => setConfig(current => ({ ...current, attributes: { ...current.attributes, ...patch } }));
  const commit = () => persist({ config: configRef.current });

  const setMembers = async members => {
    const result = await api.setRoleplayProgressionMembers(workspaceId, members);
    if (!result?.success) return showToast(result?.error || 'Could not change who progresses.', 'error');
    await onChanged();
  };

  const saveTrait = async draft => {
    const result = await api.saveRoleplayTrait(workspaceId, draft);
    if (!result?.success) return showToast(result?.error || 'Could not save it.', 'error');
    setTraitDraft(null);
    await onChanged();
  };
  const removeTrait = async trait => {
    const result = await api.deleteRoleplayTrait(workspaceId, trait.id);
    setDeletingTrait(null);
    if (!result?.success) return showToast(result?.error || 'Could not delete it.', 'error');
    await onChanged();
  };


  const on = mode !== 'off';
  const turnOn = enabled => persist({ mode: enabled ? 'levels' : 'off' });

  return (
    <section aria-label="Progression">
      <RulesIntro title="Progression" text="XP raises a character's level, and attributes rise when the story earns it." enabled={on} onToggle={turnOn} />
      {!on ? (
        <EmptyRules icon={ChevronsUp} title="Progression is off" text="No levels and no XP. Resources still change, and you can turn this on whenever the campaign needs it." action={<Button variant="primary" size="sm" onClick={() => turnOn(true)}>Turn on progression</Button>} />
      ) : (
        <>
          <AiLane
            policy={effectivePolicy(config.policy, autoApplyAll)}
            autoApplyAll={autoApplyAll}
            onAutoApplyAll={onAutoApplyAll}
            onPolicy={policy => saveConfig({ policy })}
            perms={[
              { on: true, label: 'Adds XP' },
              { on: !config.xp.aiOnlyAdds, label: 'Takes XP' },
              { on: config.attributes.aiRaises, label: 'Raises attributes' },
              { on: config.attributes.aiLowers, label: 'Lowers attributes' }
            ]}
          >
            <AiPolicyPart value={config.policy} autoApplyAll={autoApplyAll} onAutoApplyAll={onAutoApplyAll} onChange={policy => saveConfig({ policy })} />
            <AiRulesPart title="The AI may">
              <AiCheck checked={!config.xp.aiOnlyAdds} onChange={value => saveConfig({ xp: { ...config.xp, aiOnlyAdds: !value } })} label="Take XP away" help="Off, it only adds. You can still take XP on the sheet." />
              <AiCheck checked={config.attributes.aiRaises} onChange={aiRaises => saveConfig({ attributes: { ...config.attributes, aiRaises } })} label="Raise attributes" help="Training, a hard-won fight, a new level. One point at a time, and it says why." />
              <AiCheck checked={config.attributes.aiLowers} onChange={aiLowers => saveConfig({ attributes: { ...config.attributes, aiLowers } })} label="Lower attributes" help="For lasting injuries, curses or age." />
            </AiRulesPart>
            <AiRulesPart title="When to give XP" aside="optional">
              <ResizableTextarea aria-label="When to give XP" storageKey="rules-xp-guidance" value={config.xp.guidance} onChange={event => draftXp({ guidance: event.target.value })} onBlur={commit} placeholder="Winning fights, finishing quests and clever solutions. About 50 for a small win, 300 for a quest." />
            </AiRulesPart>
            {config.attributes.aiRaises && (
              <AiRulesPart title="When attributes go up" aside="optional">
                <ResizableTextarea aria-label="When attributes go up" storageKey="rules-attribute-guidance" value={config.attributes.guidance} onChange={event => draftAttributes({ guidance: event.target.value })} onBlur={commit} placeholder="Only after weeks of focused training or a fight that pushed them to the limit." />
                <Help>Empty uses the general rule: lasting training, a hard-won lesson or a breakthrough.</Help>
              </AiRulesPart>
            )}
          </AiLane>

          <div className="grid gap-3 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
            <RulesCard icon={TrendingUp} title="Experience" right={<Button variant="ghost" size="sm" onClick={() => setEditingXp(value => !value)}>{editingXp ? 'Done' : 'Edit'}</Button>}>
              {editingXp ? (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-end gap-x-3 gap-y-2.5">
                    <label className="flex w-36 flex-col gap-1">
                      <span className="text-xs text-text-muted">Level 2 needs</span>
                      <span className="field-input flex h-9 items-center gap-2 px-3"><NumberInput aria-label="XP for level 2" className="min-w-0 flex-1 bg-transparent text-sm tabular-nums outline-none" min={1} value={config.xp.firstGoal} onChange={firstGoal => draftXp({ firstGoal })} onBlur={commit} /><span className="text-xs text-text-subtle">XP</span></span>
                    </label>
                    <label className="flex w-28 flex-col gap-1">
                      <span className="text-xs text-text-muted">Highest level</span>
                      <MaxLevelInput value={config.xp.maxLevel} onCommit={maxLevel => saveConfig({ xp: { ...configRef.current.xp, maxLevel } })} />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-text-muted">Each next level</span>
                    <SegmentedControl className="!flex-nowrap" label="How the goal grows" value={config.xp.growth} onChange={growth => saveConfig({ xp: { ...config.xp, growth } })} options={GROWTH_OPTIONS} />
                    {config.xp.growth !== 'same' && <NumberInput aria-label="How much it grows" className="field-input h-9 w-24 px-3 text-sm tabular-nums" min={0} integer={config.xp.growth === 'add'} value={config.xp.growthAmount} onChange={growthAmount => draftXp({ growthAmount })} onBlur={commit} />}
                  </div>
                  <Help className="tabular-nums">{xpExample(config.xp)}</Help>
                </div>
              ) : (
                <XpLadder xp={config.xp} />
              )}
              <div className="flex flex-wrap gap-1.5">
                <RuleToken icon={Plus}>{config.xp.growth === 'add' ? `${formatNumber(config.xp.growthAmount)} more each level` : config.xp.growth === 'multiply' ? `×${formatNumber(config.xp.growthAmount)} each level` : 'The same each level'}</RuleToken>
                <RuleToken icon={ArrowUpToLine}>{config.xp.maxLevel ? `Highest level ${formatNumber(config.xp.maxLevel)}` : 'No highest level'}</RuleToken>
                <RuleToken icon={RefreshCw}>Extra XP carries over</RuleToken>
              </div>
            </RulesCard>

            <WhoProgresses progression={progression} groups={groups} names={names} onChange={setMembers} />
          </div>

          <RulesCard className="mt-3" icon={Sprout} title="Attributes" count={traits.length || null} right={<Button variant="ghost" size="sm" icon={Plus} onClick={() => setTraitDraft({ name: '', description: '', initialValue: 10, minimum: 1, maximum: 20 })}>Add attribute</Button>}>
            <TraitTable traits={traits} onEdit={trait => setTraitDraft(trait)} onDelete={trait => setDeletingTrait(trait)} />
            <Help>Any attribute, level or XP can be changed on the character's sheet. How much a resource grows per level is set on the resource.</Help>
          </RulesCard>
        </>
      )}

      {traitDraft && <TraitModal initial={traitDraft} onCancel={() => setTraitDraft(null)} onSave={saveTrait} />}
      {deletingTrait && (
        <ConfirmDialog
          tone="danger"
          title={`Delete ${deletingTrait.name}?`}
          message={`Every character loses ${deletingTrait.name}, with what they had in it. Race bonuses for it go too.`}
          actions={[
            { label: 'Cancel', variant: 'ghost', onClick: () => setDeletingTrait(null) },
            { label: 'Delete', variant: 'danger', autoFocus: true, onClick: () => removeTrait(deletingTrait) }
          ]}
          onClose={() => setDeletingTrait(null)}
        />
      )}
    </section>
  );
}

/** The XP each of the next levels needs, as rising steps. */
function XpLadder({ xp }) {
  const last = xp.maxLevel ? Math.min(5, xp.maxLevel) : 5;
  const steps = [];
  for (let level = 2; level <= last; level += 1) steps.push({ level, xp: grow(xp.firstGoal, xp.growth, xp.growthAmount, level - 2) });
  const top = Math.max(...steps.map(step => step.xp), 1);
  return (
    <div className="flex h-32 items-end gap-2 px-1" role="img" aria-label={xpExample(xp)}>
      {steps.map((step, index) => (
        <div key={step.level} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
          <span className="text-[0.6875rem] tabular-nums text-text-muted">{index ? '+' : ''}{formatNumber(step.xp)}</span>
          <div className="w-full rounded-t-md rounded-b-sm bg-gradient-to-b from-accent/55 to-accent/15" style={{ height: `${Math.round(24 + (step.xp / top) * 58)}px` }} />
          <span className="whitespace-nowrap text-xs text-text-secondary">Lv {step.level}</span>
        </div>
      ))}
      {(!xp.maxLevel || xp.maxLevel > last) && <div className="flex-1 pb-6 text-center text-text-subtle">…</div>}
    </div>
  );
}

const TYPE_LINES = { Characters: 'All characters', Creatures: 'All specific beings' };
const GROUP_KINDS = {
  race: { label: 'Race', type: 'Races', list: 'races' },
  species: { label: 'Species', type: 'Creatures', list: 'species' }
};
const lineKey = member => `${member.targetType}:${member.targetId}`;

const PROGRESS_WORDING = {
  label: 'Who progresses',
  included: 'Progresses',
  everyone: count => `Every character and specific being grows: ${count} now, and anyone created later. The AI only hears about those in the scene or named in the turn.`,
  chosen: count => `${count} ${count === 1 ? 'character progresses' : 'characters progress'}. Everyone else stays as they are, and the AI is told nothing about it.`,
  noPlayer: 'Choose a player character in Configuration, Scene. They always progress.'
};

/** The player always grows; everyone else through a line. Skills reuse it for who learns. */
// The card of its own: the Chosen or Everyone switch sits in the header, so the body holds only who.
export function WhoProgresses({ progression, groups, names, onChange, wording = PROGRESS_WORDING }) {
  const [adding, setAdding] = useState(false);
  const members = progression.members || [];
  const everyone = members.some(member => member.targetType === 'everyone');
  const player = progression.playerEntityId;
  const lines = members.filter(member => member.targetType !== 'everyone' && !(member.targetType === 'entity' && member.targetId === player));
  const progressing = new Set(progression.progressingIds || progression.learningIds || []);
  const count = progressing.size;
  const actorType = new Map(groups.actors.map(entity => [entity.id, entity.type]));
  const taken = new Set(lines.map(lineKey));

  const describe = member => {
    if (member.targetType === 'type') return { name: TYPE_LINES[member.targetId] || member.targetId, dot: meta(member.targetId).dot };
    if (member.targetType === 'entity') return { name: names.get(member.targetId) || 'Unknown', dot: meta(actorType.get(member.targetId) || 'Characters').dot };
    const kind = GROUP_KINDS[member.targetType];
    return { name: names.get(member.targetId) || 'Unknown', dot: meta(kind.type).dot, kind: kind.label };
  };
  const options = [
    ...Object.entries(TYPE_LINES).map(([type, label]) => ({ id: `type:${type}`, label, group: 'Everyone', dotClassName: meta(type).dot })),
    ...Object.entries(GROUP_KINDS).flatMap(([targetType, kind]) => (groups[kind.list] || []).map(entity => ({
      id: `${targetType}:${entity.id}`, label: entity.canonicalName, group: `Whole ${kind.label.toLowerCase()}`, dotClassName: meta(kind.type).dot
    }))),
    ...groups.actors.map(entity => ({ id: `entity:${entity.id}`, label: entity.canonicalName, group: meta(entity.type).label, dotClassName: meta(entity.type).dot }))
  ].map(option => {
    if (taken.has(option.id)) return { ...option, disabled: true, disabledLabel: 'Added' };
    const [type, id] = option.id.split(':');
    return type === 'entity' && progressing.has(id) ? { ...option, disabled: true, disabledLabel: wording.included } : option;
  });
  const add = key => {
    setAdding(false);
    if (!key) return;
    const index = key.indexOf(':');
    onChange([...members, { targetType: key.slice(0, index), targetId: key.slice(index + 1) }]);
  };
  const chip = 'inline-flex h-7 max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border border-border-subtle bg-tint/[0.04] pl-2.5 text-[0.8125rem] text-text-primary';

  const scopeControl = (
    <SegmentedControl
      className="shrink-0 !flex-nowrap"
      label={wording.label}
      value={everyone ? 'everyone' : 'chosen'}
      onChange={value => onChange(value === 'everyone' ? [...members, { targetType: 'everyone', targetId: '' }] : members.filter(member => member.targetType !== 'everyone'))}
      options={[{ value: 'chosen', label: 'Chosen' }, { value: 'everyone', label: 'Everyone' }]}
    />
  );

  return (
    <RulesCard icon={Users} title={wording.label} right={scopeControl}>
      {everyone ? (
        <Help>{wording.everyone(count)}</Help>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            {player && (
              <span className={`${chip} pr-2.5`}>
                <span aria-hidden="true" className={`h-2 w-2 rounded-full ${meta(actorType.get(player) || 'Characters').dot}`} />
                <span className="max-w-[10rem] truncate">{names.get(player) || 'Unknown'}</span>
                <Gamepad2 aria-hidden="true" className="h-3.5 w-3.5 text-text-subtle" data-tooltip="You play them" />
              </span>
            )}
            {lines.map(member => {
              const view = describe(member);
              return (
                <span key={lineKey(member)} className={`${chip} pr-1`}>
                  <span aria-hidden="true" className={`h-2 w-2 rounded-full ${view.dot}`} />
                  <span className="max-w-[10rem] truncate">{view.name}</span>
                  {view.kind && <span className="text-xs text-text-subtle">· whole {view.kind.toLowerCase()}</span>}
                  <button type="button" onClick={() => onChange(members.filter(item => lineKey(item) !== lineKey(member)))} aria-label={`Remove ${view.name}`} className="inline-flex h-5 w-5 items-center justify-center rounded text-text-subtle hover:bg-tint/10 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"><X aria-hidden="true" className="h-3.5 w-3.5" /></button>
                </span>
              );
            })}
            {adding ? (
              <SearchableSelect
                className="w-full sm:w-72"
                value=""
                onChange={add}
                onClose={() => setAdding(false)}
                options={options}
                placeholder={`Add ${wording.label.toLowerCase()}`}
                searchPlaceholder="Search characters, races, species"
                ariaLabel={`Add ${wording.label.toLowerCase()}`}
                searchInTrigger
                autoOpen
              />
            ) : (
              <button type="button" onClick={() => setAdding(true)} className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-border-default px-2.5 text-xs font-semibold text-text-muted hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />Add
              </button>
            )}
          </div>
          <Help>{wording.chosen(count)}</Help>
        </>
      )}
      {!player && <p className="text-xs text-status-warning">{wording.noPlayer}</p>}
    </RulesCard>
  );
}

// Empty means no highest level, which a number field cannot express.
function MaxLevelInput({ value, onCommit }) {
  const [text, setText] = useState(value ? String(value) : '');
  useEffect(() => setText(value ? String(value) : ''), [value]);
  const commit = () => {
    const number = Math.round(Number(text));
    const next = text.trim() && Number.isFinite(number) && number > 1 ? number : null;
    setText(next ? String(next) : '');
    if (next !== (value ?? null)) onCommit(next);
  };
  return (
    <input aria-label="Highest level" inputMode="numeric" className="field-input h-10 px-3 text-sm tabular-nums" value={text} placeholder="None" onChange={event => { if (/^\d*$/.test(event.target.value)) setText(event.target.value); }} onBlur={commit} onKeyDown={event => {
      if (event.key === 'Enter') event.currentTarget.blur();
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const current = Number(text) || 1;
        const next = event.key === 'ArrowUp' ? current + 1 : current - 1;
        setText(next > 1 ? String(next) : '');
      }
    }} />
  );
}

export function Block({ title, aside, icon: Icon, children }) {
  return (
    <div className="flex flex-col gap-3 border-t border-border-subtle pt-5">
      <div className="flex flex-wrap items-baseline gap-x-2.5">
        <h3 className="flex flex-1 items-center gap-2 text-sm font-semibold text-text-primary">{Icon && <Icon aria-hidden="true" className="h-3.5 w-3.5 self-center text-text-muted" />}{title}</h3>
        {aside && <Help>{aside}</Help>}
      </div>
      {children}
    </div>
  );
}

export function CheckRow({ checked, onChange, label, help }) {
  return (
    <div>
      <Checkbox checked={checked} onChange={onChange} label={label} />
      <Help className="pl-8">{help}</Help>
    </div>
  );
}

export function PolicyBlock({ label, help, value, onChange, autoApplyAll = false, onAutoApplyAll }) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-border-subtle pt-5">
      <span className="min-w-[14rem] flex-1">
        <span className="block text-[0.8125rem] font-semibold text-text-secondary">{label}</span>
        <Help>{help}</Help>
      </span>
      <SegmentedControl label={label} value={effectivePolicy(value, autoApplyAll)} onChange={async selected => {
        if (selected === APPLY_EVERYTHING) return onAutoApplyAll?.(true);
        if (autoApplyAll) await onAutoApplyAll?.(false);
        return onChange(selected);
      }} options={POLICY_OPTIONS} />
    </div>
  );
}

// A stat block: every number sits under its own column name, so none of them needs explaining.
// Below 36rem the meaning drops under the name and the numbers keep their columns.
const TRAIT_GRID = 'grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem_3.25rem_2rem] gap-x-2 @min-[36rem]:grid-cols-[7.5rem_4rem_4rem_4rem_minmax(0,1fr)_2rem] @min-[36rem]:gap-x-3';
const TRAIT_HEAD = 'text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-text-subtle';

function TraitTable({ traits, onEdit, onDelete }) {
  if (!traits.length) {
    return <p className="rounded-control border border-dashed border-border-subtle px-4 py-5 text-center text-[0.8125rem] text-text-muted">No attributes yet. Strength, Agility, Intellect or whatever this world measures.</p>;
  }
  return (
    <div className="@container">
      <div className="divide-y divide-border-subtle overflow-hidden rounded-control border border-border-subtle">
        <div className={`${TRAIT_GRID} items-center bg-tint/[0.025] py-2 pl-3 pr-1.5`}>
          <span className={TRAIT_HEAD}>Attribute</span>
          <span className={`${TRAIT_HEAD} text-center`}>Starts</span>
          <span className={`${TRAIT_HEAD} text-center`}>Lowest</span>
          <span className={`${TRAIT_HEAD} text-center`}>Highest</span>
          <span className={`${TRAIT_HEAD} hidden @min-[36rem]:block`}>What it means</span>
          <span />
        </div>
        {traits.map(trait => <TraitRow key={trait.id} trait={trait} onEdit={() => onEdit(trait)} onDelete={() => onDelete(trait)} />)}
      </div>
    </div>
  );
}

function TraitRow({ trait, onEdit, onDelete }) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef(null);
  const meaning = trait.description || 'No meaning for the AI yet';
  return (
    <div className={`${TRAIT_GRID} items-center gap-y-0.5 py-2 pl-3 pr-1.5`}>
      <span className="truncate text-[0.8125rem] font-semibold text-text-primary">{trait.name}</span>
      <span className="text-center text-sm font-semibold tabular-nums text-text-primary">{formatNumber(trait.initialValue)}</span>
      <span className="text-center text-[0.8125rem] tabular-nums text-text-muted">{formatNumber(trait.minimum)}</span>
      <span className="text-center text-[0.8125rem] tabular-nums text-text-muted">{formatNumber(trait.maximum)}</span>
      <span
        className={`col-span-4 row-start-2 min-w-0 truncate text-xs @min-[36rem]:col-span-1 @min-[36rem]:row-start-auto ${trait.description ? 'text-text-muted' : 'text-text-disabled'}`}
        data-tooltip={trait.description?.length > 70 ? trait.description : undefined}
      >{meaning}</span>
      <span className="col-start-5 row-start-1 @min-[36rem]:col-start-auto @min-[36rem]:row-start-auto">
        <IconButton ref={anchorRef} icon={MoreHorizontal} size="sm" label={`${trait.name} actions`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)} />
      </span>
      <Menu anchorRef={anchorRef} open={open} onClose={() => setOpen(false)} label={`${trait.name} actions`} className="w-48">
        <MenuItem icon={Pencil} label="Edit" onSelect={() => { setOpen(false); onEdit(); }} />
        <MenuSeparator />
        <MenuItem icon={Trash2} label="Delete" danger onSelect={() => { setOpen(false); onDelete(); }} />
      </Menu>
    </div>
  );
}

function TraitModal({ initial, onCancel, onSave }) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const set = patch => setDraft(current => ({ ...current, ...patch }));
  const hint = !draft.name?.trim() ? 'Name it to save.'
    : !(Number(draft.maximum) > Number(draft.minimum)) ? 'The lowest must be below the highest.'
      : Number(draft.initialValue) < Number(draft.minimum) || Number(draft.initialValue) > Number(draft.maximum) ? 'It must start inside its range.' : '';
  const submit = async event => {
    event.preventDefault();
    if (hint) return;
    setSaving(true);
    try { await onSave(draft); } finally { setSaving(false); }
  };
  return (
    <Modal title={initial.id ? `Edit ${initial.name}` : 'New attribute'} subtitle="A number that says what a character is good at" icon={Sprout} iconClassName="text-text-secondary" onClose={() => { if (!saving) onCancel(); }} size="lg">
      <form onSubmit={submit} className="flex flex-col">
        <div className="flex flex-col gap-4 px-6 py-5">
          <div className="flex flex-col gap-1.5">
            <DialogLabel htmlFor="trait-name">Name</DialogLabel>
            <input id="trait-name" autoFocus className="field-input h-10 px-3 text-sm" value={draft.name || ''} onChange={event => set({ name: event.target.value })} placeholder="Strength" />
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            {[['minimum', 'Lowest'], ['maximum', 'Highest'], ['initialValue', 'Starts at']].map(([field, label]) => (
              <label key={field} className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-text-muted">{label}</span>
                <NumberInput className="field-input h-10 px-3 text-sm tabular-nums" value={draft[field]} onChange={value => set({ [field]: value })} />
              </label>
            ))}
          </div>
          <div className="flex flex-col gap-1.5">
            <DialogLabel>What it means to the AI</DialogLabel>
            <ResizableTextarea aria-label="What it means to the AI" storageKey="rules-attribute-meaning" value={draft.description || ''} onChange={event => set({ description: event.target.value })} placeholder="Lifting, forcing doors, melee damage." />
          </div>
        </div>
        <DialogFooter hint={hint}>
          <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" loading={saving} disabled={Boolean(hint)}>{initial.id ? 'Save' : 'Add attribute'}</Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}
