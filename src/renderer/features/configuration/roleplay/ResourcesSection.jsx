import { useRef, useState } from 'react';
import { BatteryLow, Clock3, Coffee, Gauge, Moon, MoreHorizontal, Pencil, Plus, Sparkles, Trash2, TrendingUp, Users } from 'lucide-react';
import Button from '../../../components/ui/Button';
import IconButton from '../../../components/ui/IconButton';
import ConfirmDialog from '../../../components/ui/ConfirmDialog';
import SegmentedControl from '../../../components/ui/SegmentedControl';
import { Menu, MenuItem, MenuSeparator } from '../../../components/ui/Menu';
import { ColorMark, EmptyRules, Help, RuleToken, formatNumber, formatSigned } from '../ConfigParts';
import ResourceModal, { EMPTY_RESOURCE, HoldersModal } from './ResourceModal';
import { AiLane, AiRulesPart, POLICY_LABEL, POLICY_OPTIONS, RulesIntro } from './RulesParts';
import { effectivePolicy, policySelection } from './policy-mode';

export function describeRange(definition, levels = false) {
  const unit = definition.unit ? ` ${definition.unit}` : '';
  const parts = [`${definition.startsFull === false ? 'Starts empty' : 'Starts full'}, ${formatNumber(definition.minimum)} to ${formatNumber(definition.maximum)}${unit}`];
  if (levels && definition.growthPerLevel) parts.push(`${formatSigned(definition.growthPerLevel)} per level${definition.refillOnLevelUp ? ', refills' : ''}`);
  if (definition.timeRate > 0) parts.push(`${definition.timeDirection === 'drains' ? 'drains' : 'recovers'} ${formatNumber(definition.timeRate)} per ${definition.timePeriod === 'day' ? 'day' : 'hour'}`);
  if (definition.sleepRate > 0) parts.push(`+${formatNumber(definition.sleepRate)} per hour of sleep`);
  if (definition.restRate > 0) parts.push(`+${formatNumber(definition.restRate)} per hour of rest`);
  return parts.join(' · ');
}

/** Each rule a resource follows, as one icon and a short phrase. */
export function resourceTokens(definition, levels = false) {
  const per = definition.timePeriod === 'day' ? 'day' : 'hour';
  return [
    levels && definition.growthPerLevel && { key: 'level', icon: TrendingUp, text: `${formatSigned(definition.growthPerLevel)} per level${definition.refillOnLevelUp ? ', refills' : ''}` },
    definition.timeRate > 0 && { key: 'time', icon: Clock3, text: `${definition.timeDirection === 'drains' ? '−' : '+'}${formatNumber(definition.timeRate)} per ${per}`, tooltip: `${definition.timeDirection === 'drains' ? 'Drains' : 'Recovers'} with story time` },
    definition.sleepRate > 0 && { key: 'sleep', icon: Moon, text: `+${formatNumber(definition.sleepRate)} per hour of sleep` },
    definition.restRate > 0 && { key: 'rest', icon: Coffee, text: `+${formatNumber(definition.restRate)} per hour of rest` },
    definition.lowestEffect && { key: 'lowest', icon: BatteryLow, text: `At ${formatNumber(definition.minimum)}: ${definition.lowestEffect}`, tooltip: definition.lowestEffect.length > 28 ? definition.lowestEffect : undefined, className: 'max-w-[16rem]' }
  ].filter(Boolean);
}

const mostCommon = values => {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0];
};

/** The world's resources and who holds them. Each character's current values live on their sheet. */
export default function ResourcesSection({ workspaceId, api, showToast, definitions, assignments, groups, names, levels = false, defaultPolicy = 'review', onChanged, autoApplyAll = false, onAutoApplyAll }) {
  const [editing, setEditing] = useState(null);
  const [holdersOf, setHoldersOf] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const save = async (draft, holderWrites = []) => {
    const payload = {
      ...draft,
      minimum: Number(draft.minimum),
      maximum: Number(draft.maximum),
      key: draft.key || draft.name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `resource-${Date.now()}`
    };
    const result = await api.saveRoleplayResourceDefinition(workspaceId, payload);
    if (!result?.success) {
      const duplicate = String(result?.error || '').includes('UNIQUE constraint failed');
      showToast(duplicate ? 'A resource with this name already exists. Use a different name.' : result?.error || 'Could not save the resource.', 'error');
      return null;
    }
    const definitionId = result.definition.id;
    for (const write of holderWrites) {
      const target = { workspaceId, definitionId, targetType: write.targetType, targetId: write.targetId };
      let outcome = { success: true };
      if (write.remove) outcome = await api.removeRoleplayResourceValue(target);
      else if (write.targetType !== 'entity') outcome = await api.setRoleplayResourceValue({ ...target, value: write.value });
      else {
        // Giving the resource makes the row; a new adjustment is a change, so History keeps its reason.
        if (write.give) outcome = await api.setRoleplayResourceValue({ ...target, value: {} });
        if (outcome?.success && write.maximumDelta) outcome = await api.changeRoleplayResource({
          id: crypto.randomUUID(), workspaceId, definitionId, entityId: write.targetId, delta: 0,
          maximumDelta: write.maximumDelta, reason: write.reason, source: 'manual', provenanceId: 'resource-editor'
        });
      }
      if (!outcome?.success) showToast(outcome?.error || `Could not save ${names.get(write.targetId) || 'a holder'}.`, 'error');
    }
    setEditing(null);
    setHoldersOf(null);
    await onChanged();
    return result.definition;
  };

  const startNew = () => setEditing({ ...EMPTY_RESOURCE, updatePolicy: defaultPolicy });
  // A new resource for chosen holders is empty until someone has it, so that dialog opens next.
  const saveFromEditor = async draft => {
    const saved = await save(draft);
    if (saved && !draft.id && draft.scope === 'chosen') setHoldersOf(saved);
  };
  const setPolicy = async (definition, updatePolicy) => {
    const result = await api.saveRoleplayResourceDefinition(workspaceId, { ...definition, updatePolicy });
    if (!result?.success) showToast(result?.error || `Could not change ${definition.name}.`, 'error');
  };
  const setAllPolicies = async updatePolicy => {
    for (const definition of definitions) if (definition.updatePolicy !== updatePolicy) await setPolicy(definition, updatePolicy);
    await onChanged();
  };

  const remove = async definition => {
    setDeletingBusy(true);
    const result = await api.deleteRoleplayResourceDefinition(workspaceId, definition.id);
    setDeletingBusy(false);
    if (!result?.success) return showToast(result?.error || 'Could not delete the resource.', 'error');
    setDeleting(null);
    await onChanged();
  };

  const common = mostCommon(definitions.map(definition => definition.updatePolicy || 'review')) || defaultPolicy;
  const exceptions = definitions.filter(definition => (definition.updatePolicy || 'review') !== common);
  const anyActive = autoApplyAll || definitions.some(definition => definition.updatePolicy !== 'manual');

  return (
    <section aria-label="Resources">
      <RulesIntro
        title="Resources"
        text="Numbers the AI keeps for each character, such as Health or Mana. Current values live on each sheet."
        action={definitions.length > 0 && <Button variant="primary" size="sm" icon={Plus} onClick={startNew}>New resource</Button>}
      />
      {definitions.length > 0 && (
        <AiLane
          policy={effectivePolicy(common, autoApplyAll)}
          autoApplyAll={autoApplyAll}
          onAutoApplyAll={onAutoApplyAll}
          onPolicy={setAllPolicies}
          perms={[
            { on: anyActive, label: 'Changes values' },
            { on: definitions.some(definition => definition.aiChangesMaximum && (autoApplyAll || definition.updatePolicy !== 'manual')), label: 'Changes maximums' }
          ]}
          note={exceptions.length ? exceptions.map(definition => `${definition.name}: ${POLICY_LABEL[definition.updatePolicy]}`).join(' · ') : null}
        >
          <AiRulesPart title="Each resource" aside="the lane sets them all">
            <div className="flex flex-col gap-2">
              {definitions.map(definition => (
                <div key={definition.id} className="flex items-center gap-2.5">
                  <ColorMark icon={Gauge} color={definition.color} size="h-6 w-6" />
                  <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-text-primary">{definition.name}</span>
                  <SegmentedControl className="!flex-nowrap" label={`How the AI changes ${definition.name}`} value={effectivePolicy(definition.updatePolicy || 'review', autoApplyAll)} onChange={async value => {
                    const selection = policySelection(definition.updatePolicy || 'review', autoApplyAll, value);
                    if (selection.autoApplyAll) await onAutoApplyAll?.(true);
                    else {
                      if (autoApplyAll) await onAutoApplyAll?.(false);
                      await setPolicy(definition, selection.storedPolicy);
                    }
                    await onChanged();
                  }} options={POLICY_OPTIONS} />
                </div>
              ))}
            </div>
          </AiRulesPart>
          <AiRulesPart title="What each one means">
            <Help>What moves a resource, what happens at its lowest and whether the AI can change its maximum are set on the resource itself: Edit, For the AI.</Help>
          </AiRulesPart>
        </AiLane>
      )}

      {definitions.length ? (
        <div className="grid gap-3 md:grid-cols-2">
          {definitions.map(definition => (
            <ResourceTile
              key={definition.id}
              definition={definition}
              holders={assignments.filter(item => item.definitionId === definition.id)}
              levels={levels}
              common={common}
              autoApplyAll={autoApplyAll}
              onEdit={() => setEditing(definition)}
              onHolders={() => setHoldersOf(definition)}
              onDelete={() => setDeleting(definition)}
              names={names}
            />
          ))}
          <button type="button" onClick={startNew} className="flex min-h-[9.5rem] flex-col items-center justify-center gap-1.5 rounded-card border border-dashed border-border-default px-4 text-center text-[0.8125rem] font-semibold text-text-muted transition-colors hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
            <Plus aria-hidden="true" className="h-[1.125rem] w-[1.125rem]" />New resource
            <span className="text-xs font-normal text-text-subtle">Health, Stamina, Mana or anything the story should count</span>
          </button>
        </div>
      ) : (
        <EmptyRules icon={Gauge} title="No resources yet" text="Add Health, Stamina, Mana or anything the story should count." action={<Button variant="primary" size="sm" icon={Plus} onClick={startNew}>New resource</Button>} />
      )}

      {editing && <ResourceModal initial={editing} levels={levels} autoApplyAll={autoApplyAll} onAutoApplyAll={onAutoApplyAll} onCancel={() => setEditing(null)} onSave={saveFromEditor} />}
      {holdersOf && <HoldersModal definition={holdersOf} levels={levels} workspaceId={workspaceId} api={api} groups={groups} onCancel={() => setHoldersOf(null)} onSave={save} />}
      {deleting && (
        <ConfirmDialog
          tone="danger"
          title={`Delete ${deleting.name}?`}
          message={<>Everyone loses <strong className="text-text-primary">{deleting.name}</strong>, with its values and its history.</>}
          actions={[
            { label: 'Cancel', variant: 'ghost', onClick: () => { if (!deletingBusy) setDeleting(null); } },
            { label: 'Delete resource', variant: 'danger', loading: deletingBusy, autoFocus: true, onClick: () => remove(deleting) }
          ]}
          onClose={() => { if (!deletingBusy) setDeleting(null); }}
        />
      )}
    </section>
  );
}

function ResourceTile({ definition, holders, levels, common, autoApplyAll = false, onEdit, onHolders, onDelete, names }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const chosen = definition.scope === 'chosen';
  const range = `${formatNumber(definition.minimum)} to ${formatNumber(definition.maximum)}${definition.unit ? ` ${definition.unit}` : ''}`;
  const startsFull = definition.startsFull !== false;
  const holderNames = holders.map(holder => names.get(holder.targetId) || 'Unknown').join(', ');
  const policy = definition.updatePolicy || 'review';

  return (
    <article className="flex min-w-0 flex-col gap-2.5 rounded-card border border-border-subtle bg-surface-tile py-3.5 pl-4 pr-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <ColorMark icon={Gauge} color={definition.color} size="h-8 w-8" />
        <div className="min-w-0 flex-1">
          <span className="block truncate text-[0.9375rem] font-semibold text-text-primary">{definition.name}</span>
          <span className="block truncate text-xs tabular-nums text-text-subtle">{range} · {startsFull ? 'starts full' : 'starts empty'}</span>
        </div>
        <button
          type="button"
          onClick={onHolders}
          data-tooltip={chosen ? (holderNames || 'No one yet') : 'Every character and specific being has it'}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control px-1.5 text-xs text-text-muted transition-colors hover:bg-tint/[0.06] hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <Users aria-hidden="true" className="h-3.5 w-3.5" />
          {chosen ? <>Chosen<span className="text-text-subtle">·</span><span className="tabular-nums">{holders.length}</span></> : 'Everyone'}
        </button>
        <IconButton ref={menuRef} icon={MoreHorizontal} size="sm" label={`${definition.name} actions`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(value => !value)} />
        <Menu anchorRef={menuRef} open={menuOpen} onClose={() => setMenuOpen(false)} label={`${definition.name} actions`} className="w-52">
          <MenuItem icon={Pencil} label="Edit" onSelect={() => { setMenuOpen(false); onEdit(); }} />
          <MenuItem icon={Users} label="Who has it" onSelect={() => { setMenuOpen(false); onHolders(); }} />
          <MenuSeparator />
          <MenuItem icon={Trash2} label="Delete" danger onSelect={() => { setMenuOpen(false); onDelete(); }} />
        </Menu>
      </div>
      {/* Where a new holder starts, in the resource's own colour. */}
      <div aria-hidden="true" className="mr-1.5 h-1.5 overflow-hidden rounded-full bg-tint/[0.07]">
        <div className="h-full rounded-full" style={{ width: startsFull ? '100%' : '0%', backgroundColor: definition.color }} />
      </div>
      <p className={`mr-1.5 line-clamp-2 text-[0.8125rem] leading-relaxed ${definition.description ? 'text-text-muted' : 'text-text-subtle'}`} data-tooltip={definition.description && definition.description.length > 110 ? definition.description : undefined}>
        {definition.description || 'Nothing for the AI yet. Edit it to say what moves it.'}
      </p>
      <div className="mr-1.5 flex flex-wrap gap-1.5">
        {resourceTokens(definition, levels).map(token => <RuleToken key={token.key} icon={token.icon} tooltip={token.tooltip} className={token.className}>{token.text}</RuleToken>)}
        {policy !== common && <RuleToken icon={Sparkles} tooltip="How the AI changes it, unlike the rest">{POLICY_LABEL[effectivePolicy(policy, autoApplyAll)]}</RuleToken>}
      </div>
    </article>
  );
}
