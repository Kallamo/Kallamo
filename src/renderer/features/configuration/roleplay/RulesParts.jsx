import { useRef, useState } from 'react';
import { Check, ChevronDown, Pencil, Sparkles, X } from 'lucide-react';
import Button from '../../../components/ui/Button';
import Checkbox from '../../../components/ui/Checkbox';
import Popover from '../../../components/ui/Popover';
import SegmentedControl from '../../../components/ui/SegmentedControl';
import Toggle from '../../../components/ui/Toggle';
import { Menu, MenuItem } from '../../../components/ui/Menu';
import { Help } from '../ConfigParts';
import { APPLY_EVERYTHING, POLICY_LABEL, POLICY_OPTIONS, effectivePolicy } from './policy-mode';

export { POLICY_LABEL, POLICY_OPTIONS } from './policy-mode';
const POLICY_HELP = {
  manual: 'The AI changes nothing here. You change it on the sheet.',
  review: 'Each change shows in Narrative State before it counts.',
  automatic: 'Changes count at once. Narrative State still lists them.',
  [APPLY_EVERYTHING]: 'Valid AI changes apply automatically. Capability limits and locked sheets still apply.'
};

async function selectPolicy(value, autoApplyAll, onPolicy, onAutoApplyAll) {
  if (value === APPLY_EVERYTHING) return onAutoApplyAll?.(true);
  if (autoApplyAll) await onAutoApplyAll?.(false);
  return onPolicy(value);
}

/** The head of a rules tab: what it is, an optional on/off, and its main action. */
export function RulesIntro({ title, text, enabled, onToggle, action = null }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2.5">
      <div className="min-w-[16rem] flex-1">
        <h2 className="text-base font-semibold text-text-primary">{title}</h2>
        <p className="mt-0.5 text-[0.8125rem] leading-relaxed text-text-muted">{text}</p>
      </div>
      {onToggle && (
        <label className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-[0.8125rem] text-text-secondary">
          {enabled ? 'On' : 'Off'}
          <Toggle checked={Boolean(enabled)} onChange={onToggle} ariaLabel={`Use ${title.toLowerCase()}`} />
        </label>
      )}
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/**
 * One line that says what the AI may do in this tab: how changes are applied, each permission
 * as a token, and the full rules a click away. The tab's body stays about the world itself.
 */
export function AiLane({ policy, onPolicy, autoApplyAll = false, onAutoApplyAll, perms = [], note = null, rulesLabel = 'Rules for the AI', children = null }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const menuRef = useRef(null);
  const rulesRef = useRef(null);
  const manual = !autoApplyAll && policy === 'manual';
  const shown = manual ? [{ on: false, label: 'Changes nothing' }] : perms;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2.5 rounded-card border border-border-subtle bg-tint/[0.025] px-3 py-2.5">
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[0.8125rem] font-semibold text-text-secondary">
        <Sparkles aria-hidden="true" className="h-4 w-4 text-text-muted" />The AI
      </span>
      {onPolicy && (
        <>
          <Button ref={menuRef} variant="subtle" size="sm" className="shrink-0 whitespace-nowrap" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(value => !value)}>
            {POLICY_LABEL[policy] || policy}<ChevronDown aria-hidden="true" className="ml-1 h-3.5 w-3.5" />
          </Button>
          <Menu anchorRef={menuRef} open={menuOpen} onClose={() => setMenuOpen(false)} label="How changes are applied" align="left" className="w-72">
            {POLICY_OPTIONS.map(option => (
              <MenuItem key={option.value} label={option.label} description={POLICY_HELP[option.value]} checked={policy === option.value} onSelect={async () => { setMenuOpen(false); await selectPolicy(option.value, autoApplyAll, onPolicy, onAutoApplyAll); }} />
            ))}
          </Menu>
        </>
      )}
      {shown.length > 0 && <span aria-hidden="true" className="h-[1.125rem] w-px shrink-0 bg-border-subtle" />}
      {shown.map(perm => (
        <span key={perm.label} className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border-subtle px-2 text-xs ${perm.on ? 'text-text-secondary' : 'text-text-subtle line-through decoration-text-disabled'}`}>
          {perm.on ? <Check aria-hidden="true" className="h-3 w-3 text-text-muted" /> : <X aria-hidden="true" className="h-3 w-3" />}
          {perm.label}
        </span>
      ))}
      <span className="min-w-0 flex-1" />
      {note && <span className="min-w-0 truncate text-xs text-text-subtle" data-tooltip={typeof note === 'string' && note.length > 40 ? note : undefined}>{note}</span>}
      {children && (
        <>
          <Button ref={rulesRef} variant="ghost" size="sm" icon={Pencil} className="shrink-0 whitespace-nowrap" aria-expanded={rulesOpen} onClick={() => setRulesOpen(value => !value)}>{rulesLabel}</Button>
          <Popover anchorRef={rulesRef} open={rulesOpen} onClose={() => setRulesOpen(false)} matchAnchorWidth={false} align="right" maxHeight={560} className="w-[min(26rem,calc(100vw-2rem))] !p-0">
            {children}
          </Popover>
        </>
      )}
    </div>
  );
}

/** A titled part of the Rules for the AI popover. */
export function AiRulesPart({ title, aside = null, children }) {
  return (
    <div className="flex flex-col gap-2.5 border-b border-border-subtle px-4 py-3.5 last:border-b-0">
      <span className="text-[0.8125rem] font-semibold text-text-primary">{title}{aside && <span className="ml-1.5 font-normal text-text-subtle">{aside}</span>}</span>
      {children}
    </div>
  );
}

export function AiPolicyPart({ value, onChange, autoApplyAll = false, onAutoApplyAll }) {
  return (
    <AiRulesPart title="How changes are applied">
      <SegmentedControl className="self-start" label="How changes are applied" value={effectivePolicy(value, autoApplyAll)} onChange={selected => selectPolicy(selected, autoApplyAll, onChange, onAutoApplyAll)} options={POLICY_OPTIONS} />
      <Help>{POLICY_HELP[effectivePolicy(value, autoApplyAll)] || ''}</Help>
    </AiRulesPart>
  );
}

export function AiCheck({ checked, onChange, label, help, disabled = false }) {
  return (
    <div className={disabled ? 'opacity-50' : ''}>
      <Checkbox checked={Boolean(checked)} onChange={onChange} label={label} disabled={disabled} />
      {help && <Help className="pl-8">{help}</Help>}
    </div>
  );
}

/** A card inside a rules tab, darker than the panel so it reads as an object. */
export function RulesCard({ icon: Icon, title, count = null, right = null, className = '', children }) {
  return (
    <section className={`flex min-w-0 flex-col gap-3 rounded-card border border-border-subtle bg-surface-tile p-4 ${className}`}>
      <div className="flex min-h-7 items-center gap-2">
        {Icon && <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-text-muted" />}
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary">{title}{count != null && <span className="ml-1.5 font-normal tabular-nums text-text-subtle">{count}</span>}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

/** The amber row or footer of something the AI proposed: who it is for, then Dismiss and Keep. */
export function ProposedActions({ label, onDismiss, onKeep }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap rounded-full bg-status-warning/12 px-2 py-0.5 text-xs font-semibold text-status-warning"><Sparkles aria-hidden="true" className="h-3 w-3 shrink-0" /><span className="truncate">{label}</span></span>
      <span className="flex-1" />
      <Button variant="subtle" size="sm" icon={X} onClick={onDismiss}>Dismiss</Button>
      <Button variant="ghost" size="sm" icon={Check} onClick={onKeep}>Keep</Button>
    </div>
  );
}
