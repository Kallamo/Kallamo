import { useState } from 'react';
import { AlertTriangle, BookMarked, Check, CheckCircle2, Coins, Info, Loader2, RefreshCw, ScanSearch, Sparkles, SquarePlus } from 'lucide-react';
import KindChip from '../../roleplay/KindChip';
import Button from '../../../components/ui/Button';
import SegmentedControl from '../../../components/ui/SegmentedControl';
import EntityCreationDialog from './EntityCreationDialog';
import { ConfigSection, Help, formatSigned } from '../ConfigParts';
import { describeConditionChange, describeSkillChange, entityChangeLabel, kindOf, narrativeEventLabel, startingProfileText } from '../../roleplay/changeKinds';
import { locationSizeLabel } from '../../../../shared/location-sizes';
import SEEDED_BY from '../../../../shared/seed-provenance.json';
import { APPLY_EVERYTHING } from './policy-mode';

const POLICIES = [
  { value: 'manual', title: 'Manual', description: 'The AI never changes the record. Only you do.' },
  { value: 'review', title: 'Review everything', description: 'Every AI change waits here for your approval.' },
  { value: 'automatic', title: 'Automatic', description: 'Clear changes apply right away. Unclear ones wait here.' },
  { value: APPLY_EVERYTHING, title: 'Apply everything', description: 'Every valid AI change applies automatically while capability limits remain.' }
];
const GROUP_ORDER = ['entity', 'narrative', 'scene', 'inventory', 'resource', 'progress', 'skill'];
const RECENT_STEP = 5;
const TOKEN = 'inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border border-border-subtle bg-surface-hover/25 px-2';

// Each kind present gets its own icon; All stays first.
function KindFilter({ kinds, items, value, onChange, label }) {
  return (
    <div className="custom-scrollbar min-w-0 max-w-full overflow-x-auto">
      <SegmentedControl label={label} value={kinds.includes(value) ? value : 'all'} onChange={onChange} className="!flex-nowrap" options={[
        { value: 'all', label: 'All', count: items.length },
        ...kinds.map(kind => ({ value: kind, label: '', icon: kindOf(kind).icon, tooltip: kindOf(kind).group, count: items.filter(item => item.kind === kind).length }))
      ]} />
    </div>
  );
}

/**
 * What the AI writes down after each reply, and what still needs the user. Problems come
 * first, then the rule, then the queue; housekeeping and cost close the section.
 */
export default function NarrativeStateSection({
  sectionRef, policy, onPolicy, autoApplyAll = false, creation, onCreation, pending, recent, problems, updating, metrics, names,
  onResolve, onResolveMany, onReprocess, onTidy, tidyBusy
}) {
  const [recentLimit, setRecentLimit] = useState(RECENT_STEP);
  const [creationOpen, setCreationOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [waitingKind, setWaitingKind] = useState('all');
  const [recentKind, setRecentKind] = useState('all');
  const pendingCount = pending.length;
  const status = updating
    ? { label: 'Reading the last reply', icon: Loader2, className: 'bg-status-info/12 text-status-info', spin: true }
    : pendingCount
      ? { label: `${pendingCount} to review`, className: 'bg-status-warning/12 text-status-warning' }
      : { label: 'Up to date', icon: CheckCircle2, className: 'bg-tint/[0.06] text-text-secondary' };
  const StatusIcon = status.icon;
  const kindsIn = items => [...GROUP_ORDER, 'condition', 'time'].filter(kind => items.some(item => item.kind === kind));
  const pendingKinds = kindsIn(pending);
  const recentKinds = kindsIn(recent);
  const shownRecent = recent.filter(item => recentKind === 'all' || item.kind === recentKind);
  const totals = metrics.reduce((sum, metric) => ({
    turns: sum.turns + 1,
    deep: sum.deep + (metric.deepAnalysis ? 1 : 0),
    tokens: sum.tokens + metric.triageInputTokens + metric.triageOutputTokens + metric.deepInputTokens + metric.deepOutputTokens
  }), { turns: 0, deep: 0, tokens: 0 });

  const resolveAll = async decision => {
    setBulkBusy(true);
    try { await onResolveMany(pending, decision); } finally { setBulkBusy(false); }
  };

  return (
    <ConfigSection
      id="narrative-state"
      sectionRef={sectionRef}
      icon={BookMarked}
      title="Narrative State"
      description="After each reply the AI writes down what changed. That record is what it remembers next turn."
      status={(
        <span className={`inline-flex h-6.5 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold ${status.className}`}>
          {StatusIcon && <StatusIcon aria-hidden="true" className={`h-3.5 w-3.5 ${status.spin ? 'animate-spin motion-reduce:animate-none' : ''}`} />}
          {status.label}
        </span>
      )}
    >
      <div className="flex flex-col gap-5">
        {problems.length > 0 && (
          <div className="-mt-1 divide-y divide-status-warning/15 overflow-hidden rounded-card border border-status-warning/30 bg-status-warning/[0.04]">
            {problems.map(problem => (
              <div key={problem.key} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 sm:flex-nowrap">
                {problem.tone === 'warning'
                  ? <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0 text-status-warning" />
                  : <Info aria-hidden="true" className="h-4 w-4 shrink-0 text-status-info" />}
                <span className="min-w-0 flex-1 text-[0.8125rem] leading-relaxed">
                  <span className="font-semibold text-text-primary">{problem.title}</span>
                  {problem.detail && <span className="text-text-muted"> {problem.detail}</span>}
                </span>
                <Button variant="ghost" size="sm" className="shrink-0 whitespace-nowrap" icon={problem.tone === 'warning' ? RefreshCw : null} onClick={problem.onFix}>{problem.action}</Button>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-2">
          {/* Only what is set here: each Rules exception and the creation policy live in their own place. */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-card border border-border-subtle bg-tint/[0.025] px-3 py-2.5">
            <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[0.8125rem] font-semibold text-text-secondary"><Sparkles aria-hidden="true" className="h-4 w-4 text-text-muted" />The AI</span>
            <SegmentedControl label="How AI changes are applied" value={policy} onChange={onPolicy} className="!flex-nowrap" options={POLICIES.map(option => ({ value: option.value, label: option.title === 'Review everything' ? 'Review' : option.title, tooltip: option.description }))} />
            <span className="min-w-0 flex-1" />
            <Button variant="ghost" size="sm" icon={SquarePlus} className="shrink-0 whitespace-nowrap" onClick={() => setCreationOpen(true)}>What it may create</Button>
          </div>
          <Help>
            {policy === 'manual'
              ? 'Only you change the record, on the sheets and in the chat panel. Rules exceptions are paused.'
              : policy === 'review' ? 'Review: every AI change waits here.'
              : policy === APPLY_EVERYTHING ? 'Apply everything: every valid AI change applies automatically. Capability limits and locked sheets still apply.'
              : 'Automatic: clear changes apply at once; unclear ones wait here.'}
          </Help>
        </div>
        {creationOpen && <EntityCreationDialog value={creation} updatePolicy={policy} autoApplyAll={autoApplyAll} onSave={onCreation} onClose={() => setCreationOpen(false)} />}

        <div>
          <div className="mb-2.5 flex flex-wrap items-center gap-2.5">
            <h3 className="whitespace-nowrap text-sm font-semibold text-text-primary">Waiting for you</h3>
            {pendingKinds.length > 1 && <KindFilter kinds={pendingKinds} items={pending} value={waitingKind} onChange={setWaitingKind} label="Show waiting changes" />}
            <span className="flex-1" />
            {pendingCount > 1 && (
              <span className="flex shrink-0 gap-1.5">
                <Button variant="subtle" size="sm" disabled={bulkBusy} onClick={() => resolveAll('rejected')}>Reject all</Button>
                <Button variant="ghost" size="sm" loading={bulkBusy} onClick={() => resolveAll('approved')}>Approve all</Button>
              </span>
            )}
          </div>
          {pendingCount ? (
            <div className="overflow-hidden rounded-card border border-border-subtle bg-surface-inset [&>*:first-child]:border-t-0">
              {pending.filter(item => waitingKind === 'all' || item.kind === waitingKind).map(item => <PendingItem key={`${item.kind}:${item.id}`} item={item} names={names} onResolve={onResolve} />)}
            </div>
          ) : (
            <p className="flex items-center gap-2 rounded-card border border-dashed border-border-subtle px-4 py-3 text-[0.8125rem] text-text-muted">
              <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-text-subtle" />
              {totals.turns || recent.length ? 'Nothing waits for you. New AI changes show up here.' : 'The record starts with the first reply in a roleplay chat.'}
            </p>
          )}
        </div>

        {recent.length > 0 && (
          <div>
            <div className="mb-2.5 flex flex-wrap items-center gap-2.5">
              <h3 className="whitespace-nowrap text-sm font-semibold text-text-primary">Recent changes</h3>
              {recentKinds.length > 1 && <KindFilter kinds={recentKinds} items={recent} value={recentKind} onChange={setRecentKind} label="Show recent changes" />}
            </div>
            <div className="divide-y divide-border-subtle overflow-hidden rounded-card border border-border-subtle bg-surface-inset">
              {shownRecent.slice(0, recentLimit).map(item => {
                const view = describeChange(item, names);
                return (
                  <div key={`${item.kind}:${item.id}`} className={`flex items-center gap-3 px-3.5 py-2.5 ${item.status === 'rejected' ? 'opacity-55' : ''}`}>
                    <KindChip kind={item.kind} label={view.label} className="max-w-[10rem]" />
                    <span className={`min-w-0 flex-1 truncate text-[0.8125rem] text-text-secondary ${item.status === 'rejected' ? 'line-through' : ''}`} data-tooltip={view.title.length > 90 ? view.title : undefined}>{view.title}</span>
                    {view.who && <span className="hidden max-w-[12.5rem] shrink-0 truncate text-xs text-text-subtle sm:block">{view.who}</span>}
                  </div>
                );
              })}
              {shownRecent.length > recentLimit && (
                <div className="flex justify-center p-1.5">
                  <Button variant="subtle" size="sm" onClick={() => setRecentLimit(limit => limit + RECENT_STEP)}>Show {Math.min(RECENT_STEP, shownRecent.length - recentLimit)} more</Button>
                </div>
              )}
            </div>
            <Help className="mt-2">Already in the record. The Roleplay panel in the chat shows them turn by turn.</Help>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
          <Button variant="ghost" size="sm" icon={Sparkles} loading={tidyBusy} onClick={onTidy} data-tooltip="Finds statements stored twice and passing scene detail kept as lasting fact. You see the list before anything changes.">Tidy the record</Button>
          <span className="flex-1" />
          {totals.turns ? (
            <span className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-text-muted">
              <span className={TOKEN} data-tooltip={`Average over the last ${totals.turns} ${totals.turns === 1 ? 'turn' : 'turns'}`}><Coins aria-hidden="true" className="h-3 w-3" />{compactTokens(totals.tokens / totals.turns)} per turn</span>
              <span className={TOKEN}>{compactTokens(totals.tokens)} in total</span>
              <span className={TOKEN}><ScanSearch aria-hidden="true" className="h-3 w-3" />{totals.deep} of {totals.turns} read in depth</span>
            </span>
          ) : <span className="text-xs text-text-subtle">No turn read yet.</span>}
        </div>
      </div>
    </ConfigSection>
  );
}

function PendingItem({ item, names, onResolve }) {
  const [busy, setBusy] = useState(false);
  const view = describeChange(item, names);
  const doubt = classificationChoice(item);
  const [nature, setNature] = useState(doubt?.value);
  const resolve = async decision => {
    setBusy(true);
    try { await onResolve(item, decision, doubt && decision === 'approved' ? { [doubt.field]: nature } : undefined); } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-wrap items-start gap-3.5 border-t border-border-subtle p-3.5 sm:flex-nowrap">
      <KindChip kind={item.kind} label={view.label} className="mt-px max-w-[10rem]" />
      <div className="min-w-0 flex-1">
        <p className={`text-[0.8125rem] leading-relaxed text-text-primary ${item.kind === 'narrative' ? 'font-medium' : 'font-semibold'}`}>{view.title}</p>
        {view.detail && <p className="mt-0.5 text-xs leading-relaxed text-text-muted">{view.detail}</p>}
        {view.who && <p className="mt-1 text-xs text-text-subtle">{view.who}</p>}
        {doubt && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2.5 rounded-control border border-status-warning/30 bg-status-warning/[0.05] px-3 py-2.5">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0 text-status-warning" />
            <span className="min-w-[12rem] flex-1 text-xs leading-relaxed text-text-secondary">{doubt.question}</span>
            <SegmentedControl label="Create as" value={nature} options={doubt.options} onChange={setNature} />
          </div>
        )}
      </div>
      <div className="flex shrink-0 gap-1.5">
        <Button variant="subtle" size="sm" disabled={busy} onClick={() => resolve('rejected')}>Reject</Button>
        <Button variant="ghost" size="sm" icon={Check} disabled={busy} onClick={() => resolve('approved')}>Approve</Button>
      </div>
    </div>
  );
}

/** Label, one line of what changed, an optional detail and who it is about. */
export function describeChange(item, names) {
  const name = id => names.get(id) || 'Someone';
  if (item.kind === 'entity') {
    const identity = item.identityUpdate;
    if (identity) {
      return {
        label: entityChangeLabel(item),
        title: identity.canonicalName ? `${identity.previousCanonicalName} → ${identity.canonicalName}` : `${identity.previousCanonicalName}: ${(identity.aliases || []).join(', ')}`,
        detail: [identity.reason, identity.canonicalName && !identity.mergeIntoId ? 'The previous name stays as an alias.' : ''].filter(Boolean).join(' ')
      };
    }
    const proposal = item.proposal || {};
    const placement = proposal.type === 'Locations' && (proposal.size || proposal.insideId)
      ? [locationSizeLabel(proposal.size), proposal.insideId ? `inside ${name(proposal.insideId)}` : ''].filter(Boolean).join(' ')
      : '';
    const provisional = item.status === 'pending' && item.createdEntity && item.entityId;
    return {
      label: entityChangeLabel(item),
      title: proposal.name || 'Unnamed',
      detail: [placement ? `${placement}.` : '', item.status === 'conflicting' ? `Unclear: ${proposal.reason || proposal.description || ''}` : proposal.description || proposal.reason,
        item.status === 'pending' && proposal.decision === 'ambiguous' && proposal.description ? proposal.reason : '', startingProfileText(proposal.startingProfile)].filter(Boolean).join(' '),
      who: [
        proposal.groupId ? `Of ${name(proposal.groupId)}` : '',
        proposal.derivedFromId ? `Made from ${name(proposal.derivedFromId)}` : '',
        provisional ? 'In the story since this turn' : ''
      ].filter(Boolean).join(' · ')
    };
  }
  if (item.kind === 'narrative') {
    const event = item.record.proposal.changeSet.event;
    // What the bundled story wrote is signed by Kallamo, beside whoever it is about.
    const seeded = item.record.proposal.provenance?.interpreterId === SEEDED_BY.interpreterId;
    const about = (event.participants || []).map(participant => names.get(participant.entityId)).filter(Boolean);
    return {
      label: narrativeEventLabel(item.record),
      title: event.description,
      who: seeded
        ? [SEEDED_BY.label, ...about].join(' · ')
        : (event.participants || []).map(participant => name(participant.entityId)).join(', ')
    };
  }
  if (item.kind === 'scene') {
    const patch = item.patch || {};
    if (Object.hasOwn(patch, 'locationId') && patch.locationId) {
      return { label: 'Moved', title: `The scene is now at ${name(patch.locationId)}.`, detail: describeCast(patch, names) };
    }
    return { label: 'Scene', title: describeCast(patch, names) || 'Who is present changed.' };
  }
  if (item.kind === 'inventory') {
    const patch = item.patch || {};
    const itemName = name(patch.itemId);
    const to = patch.toHolderId ? name(patch.toHolderId) : patch.locationId ? name(patch.locationId) : null;
    const from = patch.fromHolderId ? name(patch.fromHolderId) : patch.fromLocationId ? name(patch.fromLocationId) : null;
    const quantity = patch.quantity ? `${patch.quantity} × ` : '';
    const title = !to && !from && patch.equipped !== undefined
      ? `${itemName} ${patch.equipped ? 'equipped' : 'put away'} by ${name(patch.holderId)}`
      : `${quantity}${itemName}${from ? ` from ${from}` : ''}${to ? ` to ${to}` : ' removed'}`;
    const label = !to && !from && patch.equipped !== undefined ? (patch.equipped ? 'Equipped' : 'Put away') : to && from ? 'Handed over' : to ? 'Gained' : 'Removed';
    return { label, title };
  }
  if (item.kind === 'resource') {
    const delta = item.delta ?? item.nextValue - item.previousValue;
    return {
      label: item.definitionName || 'Resource',
      title: `${name(item.entityId)}: ${item.definitionName || 'Resource'} ${formatSigned(delta)}`,
      detail: item.reason || ''
    };
  }
  if (item.kind === 'progress') {
    const trait = item.traitName || 'Attribute';
    const title = item.kind === 'progress' && item.progressKind === 'xp'
      ? `${name(item.entityId)}: XP ${formatSigned(item.delta)}`
      : item.progressKind === 'level'
        ? `${name(item.entityId)} reached level ${item.nextValue}`
        : `${name(item.entityId)}: ${trait} ${item.previousValue} → ${item.nextValue}`;
    return {
      label: item.progressKind === 'xp' ? 'XP' : item.progressKind === 'level' ? 'Level' : trait,
      title,
      detail: item.reason || ''
    };
  }
  if (item.kind === 'skill') {
    return { label: item.skillName, title: describeSkillChange(item, name(item.entityId)), detail: item.reason || '' };
  }
  if (item.kind === 'condition') return { label: item.conditionName || 'Condition', title: describeConditionChange(item, name(item.entityId)), detail: item.reason || '' };
  return { label: 'Change', title: 'The record changed.' };
}

/** When the interpreter was unsure whether it is one thing or a kind, the choice the user makes on approval. */
function classificationChoice(item) {
  const proposal = item.kind === 'entity' && !item.identityUpdate ? item.proposal || {} : {};
  if (!proposal.classificationDoubt) return null;
  if (proposal.type === 'Items') {
    return {
      field: 'itemNature',
      value: proposal.itemNature || 'unique',
      question: proposal.itemNature === 'type' ? 'Read as an ordinary item, but the reply may give it a name or an owner of its own.' : 'Read as a named item, but it may be an ordinary kind of thing.',
      options: [{ value: 'unique', label: 'Named item' }, { value: 'type', label: 'Ordinary item' }]
    };
  }
  if (proposal.type === 'Creatures') {
    return {
      field: 'scope',
      value: proposal.scope || 'individual',
      question: proposal.scope === 'group' ? 'Read as a species, but the reply may mean one creature in the scene.' : 'Read as one creature, but the reply may mean its whole kind.',
      options: [{ value: 'individual', label: 'Specific creature' }, { value: 'group', label: 'Species group' }]
    };
  }
  return null;
}

function describeCast(patch, names) {
  const list = (ids, unnamed = 'someone', none = 'no one') => ids.map(id => names.get(id) || unnamed).join(', ') || none;
  const nearby = [...new Set([...(patch.possibleObserverIds || []), ...(patch.nearbyIds || [])])];
  return [
    patch.participantIds ? `Taking part: ${list(patch.participantIds)}.` : '',
    patch.possibleObserverIds || patch.nearbyIds ? `Nearby: ${list(nearby)}.` : '',
    patch.objectIds ? `Objects here: ${list(patch.objectIds, 'something', 'nothing')}.` : ''
  ].filter(Boolean).join(' ');
}

function compactTokens(value) {
  const number = Math.round(Number(value) || 0);
  if (number >= 1e6) return `${(number / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (number >= 1e3) return `${(number / 1e3).toFixed(1).replace(/\.0$/, '')}k`;
  return String(number);
}
