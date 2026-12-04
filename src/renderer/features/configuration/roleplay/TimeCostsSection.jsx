import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Building2, CalendarDays, DoorClosed, DoorOpen, Hourglass, Info, Mountain, Pencil, Plus, Route, Signpost, Store, X } from 'lucide-react';
import Button from '../../../components/ui/Button';
import IconButton from '../../../components/ui/IconButton';
import NumberInput from '../../../components/ui/NumberInput';
import SelectMenu from '../../../components/ui/SelectMenu';
import ResizableTextarea from '../../../components/ui/ResizableTextarea';
import { RuleToken } from '../ConfigParts';
import { RulesIntro } from './RulesParts';

// The order and words follow the steps the turn reads from where two locations sit in Worldbuild.
const STEPS = {
  'inside-place': { icon: DoorOpen, name: 'Inside a place', of: 'between its spots, or in and out of one', example: 'The bar to the back room, a cabin to the deck.' },
  'between-places': { icon: Store, name: 'Between places', of: 'of one area', example: 'The tavern to the market, the bridge to the hangar.' },
  'across-area': { icon: Signpost, name: 'Across an area', of: 'to another of its districts', example: 'The harbor quarter to the old town.' },
  'between-areas': { icon: Building2, name: 'Between areas', of: 'of one region', example: 'One city to the next, a station to its moon base.' },
  'between-regions': { icon: Mountain, name: 'Between regions', of: 'or with nothing in common', example: 'Across a kingdom, from one planet to another.' }
};

const LONGEST_TIP = 'Every move takes at least the shortest. The longest is used only when moving was all the turn did.';
const SAVE_DELAY = 600;

function unitsFor(minutesPerDay) {
  return [{ value: 1, label: 'min' }, { value: 60, label: 'hours' }, { value: minutesPerDay, label: 'days' }];
}

// The largest unit that holds the minutes whole, so 120 reads as 2 hours and 90 stays 90 min.
function unitOf(minutes, minutesPerDay) {
  if (minutes >= minutesPerDay && minutes % minutesPerDay === 0) return minutesPerDay;
  if (minutes >= 60 && minutes % 60 === 0) return 60;
  return 1;
}

function unitName(unit, count, minutesPerDay) {
  if (unit === minutesPerDay) return count === 1 ? 'day' : 'days';
  if (unit === 60) return count === 1 ? 'hour' : 'hours';
  return 'min';
}

/** "1 to 5 min", "30 min to 2 hours": one unit when both ends share it. */
export function describeRange(minimum, maximum, minutesPerDay) {
  const low = unitOf(minimum, minutesPerDay);
  const high = unitOf(maximum, minutesPerDay);
  if (low === high) return `${minimum / low} to ${maximum / high} ${unitName(high, maximum / high, minutesPerDay)}`;
  return `${minimum / low} ${unitName(low, minimum / low, minutesPerDay)} to ${maximum / high} ${unitName(high, maximum / high, minutesPerDay)}`;
}

/**
 * How far the clock moves when the story does not say: what a turn does, and how far it goes.
 * Changes save on their own, like the other rules tabs.
 */
export default function TimeCostsSection({ matrix, calendar, onSave, onOpenCalendar, onOpenEntity, unsizedLocations = [] }) {
  const [draft, setDraft] = useState(matrix);
  const [openId, setOpenId] = useState(null);
  const [pointed, setPointed] = useState(null);
  const timer = useRef(null);
  const latest = useRef(null);

  // While a row is open the draft is the writer's; a way with no words yet would vanish on reload.
  const editing = useRef(false);
  editing.current = Boolean(openId);
  useEffect(() => { if (!editing.current) setDraft(matrix); }, [matrix]);

  const flush = () => {
    clearTimeout(timer.current);
    timer.current = null;
    if (latest.current) {
      const next = latest.current;
      latest.current = null;
      onSave(next);
    }
  };
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const change = recipe => setDraft(current => {
    const next = recipe(current);
    latest.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY);
    return next;
  });
  const updateCategory = (id, patch) => change(current => ({ ...current, categories: current.categories.map(item => item.id === id ? { ...item, ...patch } : item) }));
  const updateStep = (id, recipe) => change(current => ({ ...current, travel: (current.travel || []).map(item => item.id === id ? recipe(item) : item) }));
  // Closing a row tidies it the way saving will: a way with no words goes, and no range runs backwards.
  const tidy = item => ({ ...item, maximumMinutes: Math.max(item.minimumMinutes, item.maximumMinutes) });
  const toggle = id => {
    flush();
    setDraft(current => ({
      ...current,
      categories: (current.categories || []).map(tidy),
      travel: (current.travel || []).map(step => ({ ...tidy(step), ways: (step.ways || []).filter(way => way.when.trim()).map(tidy) }))
    }));
    setOpenId(current => current === id ? null : id);
  };

  const minutesPerDay = Math.max(1, Number(calendar?.hoursPerDay) || 24) * 60;
  const categories = draft.categories || [];
  const travel = (draft.travel || []).filter(step => STEPS[step.id]);

  return (
    <section aria-label="Time costs">
      <RulesIntro
        title="Time costs"
        text="How far the clock moves when the story doesn't say. Time written in the story always wins."
        action={onOpenCalendar && (
          <div className="flex flex-wrap items-center gap-2">
            <RuleToken icon={CalendarDays} tooltip={calendar?.name ? `Set by ${calendar.name}. Days in a timeskip follow it.` : 'Days in a timeskip follow it.'}>
              A day has {Math.round(minutesPerDay / 60)} hours
            </RuleToken>
            <Button variant="ghost" size="sm" onClick={onOpenCalendar}>Open Calendar</Button>
          </div>
        )}
      />

      <div className="flex flex-col gap-4">
        <Ruler categories={categories} travel={travel} minutesPerDay={minutesPerDay} active={openId || pointed} />

        <RulesCard icon={Hourglass} title="Actions" subtitle="What a turn does, when it does not say how long">
          {categories.map(category => openId === category.id ? (
            <ActionEditor key={category.id} category={category} minutesPerDay={minutesPerDay} onChange={patch => updateCategory(category.id, patch)} onDone={() => toggle(category.id)} />
          ) : (
            <div key={category.id} onMouseEnter={() => setPointed(category.id)} onMouseLeave={() => setPointed(null)} className="grid grid-cols-[minmax(0,1fr)_2rem] items-center gap-x-3 py-2.5 pl-1 pr-1.5 @min-[36rem]:grid-cols-[6rem_minmax(0,1fr)_auto_2rem]">
              <span className="text-[0.8125rem] font-semibold text-text-primary">{category.name}</span>
              <span className="hidden truncate text-[0.8125rem] text-text-muted @min-[36rem]:block">{category.guidance || 'No guidance yet'}</span>
              <Range className="col-start-1 row-start-2 @min-[36rem]:col-start-auto @min-[36rem]:row-start-auto">{describeRange(category.minimumMinutes, category.maximumMinutes, minutesPerDay)}</Range>
              <IconButton icon={Pencil} size="sm" label={`Edit ${category.name}`} className="col-start-2 row-span-2 row-start-1 @min-[36rem]:col-start-auto @min-[36rem]:row-span-1" onClick={() => toggle(category.id)} />
            </div>
          ))}
        </RulesCard>

        <RulesCard icon={Route} title="Moving between locations" subtitle="Read from where the two locations sit in Worldbuild">
          {travel.map(step => {
            const meta = STEPS[step.id];
            if (openId === step.id) {
              return <MoveEditor key={step.id} step={step} meta={meta} minutesPerDay={minutesPerDay} onChange={recipe => updateStep(step.id, recipe)} onDone={() => toggle(step.id)} />;
            }
            const ways = (step.ways || []).length;
            return (
              <div key={step.id} onMouseEnter={() => setPointed(step.id)} onMouseLeave={() => setPointed(null)} className="grid grid-cols-[2rem_minmax(0,1fr)_2rem] items-center gap-x-3 py-2.5 pl-1 pr-1.5 @min-[36rem]:grid-cols-[2rem_minmax(0,1fr)_auto_2rem]">
                <StepMark icon={meta.icon} />
                <span className="min-w-0">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[0.8125rem] font-semibold text-text-primary">{meta.name} <span className="font-normal text-text-muted">{meta.of}</span></span>
                    {ways > 0 && <RuleToken icon={Plus} className="h-5">{ways} other {ways === 1 ? 'way' : 'ways'}</RuleToken>}
                  </span>
                  <span className="hidden truncate text-xs text-text-subtle @min-[36rem]:block">{meta.example}</span>
                  <Range className="block @min-[36rem]:hidden">{describeRange(step.minimumMinutes, step.maximumMinutes, minutesPerDay)}</Range>
                </span>
                <Range className="hidden @min-[36rem]:block">{describeRange(step.minimumMinutes, step.maximumMinutes, minutesPerDay)}</Range>
                <IconButton icon={Pencil} size="sm" label={`Edit ${meta.name.toLowerCase()}`} onClick={() => toggle(step.id)} />
              </div>
            );
          })}
          <UnsizedWarning locations={unsizedLocations} onOpenEntity={onOpenEntity} />
          <div className="mt-2 flex items-center gap-2.5 rounded-control bg-tint/[0.025] px-3 py-2.5 text-xs text-text-muted">
            <DoorClosed aria-hidden="true" className="h-4 w-4 shrink-0 text-text-subtle" />
            <span className="min-w-0 flex-1">A road, door or portal linked between two locations makes the trip count as <b className="font-semibold text-text-secondary">Between places</b> at most.</span>
          </div>
        </RulesCard>
      </div>
    </section>
  );
}

function RulesCard({ icon: Icon, title, subtitle, children }) {
  return (
    <section className="@container flex min-w-0 flex-col gap-1 rounded-card border border-border-subtle bg-surface-inset px-4 pb-3 pt-3.5">
      <div className="mb-1 flex min-w-0 items-center gap-2">
        <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-text-muted" />
        <h3 className="shrink-0 text-sm font-semibold text-text-primary">{title}</h3>
        <span className="min-w-0 flex-1 truncate text-xs text-text-subtle">{subtitle}</span>
      </div>
      <div className="flex flex-col divide-y divide-border-subtle">{children}</div>
    </section>
  );
}

function StepMark({ icon: Icon }) {
  return (
    <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control border border-border-subtle bg-tint/[0.04] text-text-muted">
      <Icon className="h-4 w-4" />
    </span>
  );
}

function Range({ children, className = '' }) {
  return <span className={`whitespace-nowrap text-[0.8125rem] font-semibold tabular-nums text-text-primary @min-[36rem]:text-right ${className}`}>{children}</span>;
}

// Actions in the accent, moves in grey, on one logarithmic scale from a minute to a year.
function Ruler({ categories, travel, minutesPerDay, active }) {
  const yearMinutes = minutesPerDay * 365;
  const scale = minutes => Math.max(0, Math.min(1, Math.log(Math.max(1, minutes)) / Math.log(yearMinutes))) * 100;
  const ticks = useMemo(() => [
    { label: '1 min', minutes: 1 },
    { label: '1 hour', minutes: 60 },
    { label: '1 day', minutes: minutesPerDay },
    { label: '1 week', minutes: minutesPerDay * 7 },
    { label: '1 month', minutes: minutesPerDay * 30 },
    { label: '1 year', minutes: yearMinutes }
  ], [minutesPerDay, yearMinutes]);
  const rows = (items, tone) => items.map(item => {
    const left = scale(item.minimumMinutes);
    const right = scale(item.maximumMinutes);
    const on = active === item.id;
    const dim = active && !on;
    return (
      <div key={item.id} className="grid h-5 grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-3">
        <span className={`truncate text-xs font-semibold ${on ? 'text-text-primary' : 'text-text-muted'}`}>{item.name || STEPS[item.id]?.name}</span>
        <span className="relative h-2">
          {ticks.slice(1, -1).map(tick => <span key={tick.label} className="absolute -inset-y-1 w-px bg-tint/[0.07]" style={{ left: `${scale(tick.minutes)}%` }} />)}
          <b className={`absolute inset-y-0 rounded-full ${tone} ${on ? 'opacity-100 ring-[3px] ring-accent/20' : dim ? 'opacity-35' : 'opacity-75'}`} style={{ left: `${left}%`, width: `${Math.max(0.8, right - left)}%`, minWidth: '0.5rem' }} />
        </span>
      </div>
    );
  });
  return (
    <div className="rounded-card border border-border-subtle bg-surface-inset px-5 pb-3 pt-3.5" aria-hidden="true">
      <div className="flex flex-col gap-1">{rows(categories, 'bg-accent')}</div>
      {travel.length > 0 && <div className="my-2 h-px bg-border-subtle" />}
      <div className="flex flex-col gap-1">{rows(travel, 'bg-text-secondary')}</div>
      <div className="mt-2 grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3">
        <span />
        <span className="relative block h-4.5">
          {ticks.map((tick, index) => (
            <span key={tick.label} className="absolute whitespace-nowrap text-xs text-text-subtle" style={{ left: `${scale(tick.minutes)}%`, transform: index === 0 ? 'none' : index === ticks.length - 1 ? 'translateX(-100%)' : 'translateX(-50%)' }}>{tick.label}</span>
          ))}
        </span>
      </div>
    </div>
  );
}

// A number with its own unit. The unit is kept while typing, so 1 then 15 in hours stays hours.
function DurationField({ label, minutes, minutesPerDay, onChange, info = null, compact = false }) {
  const [unit, setUnit] = useState(() => unitOf(minutes, minutesPerDay));
  const amount = Math.max(1, Math.round(minutes / unit));
  return (
    <label className="flex flex-col gap-1">
      <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-text-muted">
        {label}
        {info && <span data-tooltip={info} className="inline-flex text-text-subtle"><Info aria-hidden="true" className="h-3 w-3" /></span>}
      </span>
      <span className="flex h-8 items-stretch overflow-hidden rounded-control border border-border-default bg-surface-input focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15">
        <NumberInput aria-label={label} min={1} value={amount} onChange={value => onChange(value * unit)} className={`${compact ? 'w-11' : 'w-14'} bg-transparent px-2 text-right text-[0.8125rem] tabular-nums text-text-primary outline-none`} />
        <span className="w-px bg-border-subtle" />
        <SelectMenu
          unboxed
          ariaLabel={`${label} unit`}
          className="w-[5.25rem] [&>button]:!min-h-0 [&>button]:h-full [&>button]:rounded-none [&>button]:text-[0.8125rem]"
          value={unit}
          options={unitsFor(minutesPerDay)}
          onChange={next => { setUnit(next); onChange(amount * next); }}
        />
      </span>
    </label>
  );
}

function RangeFields({ value, minutesPerDay, onChange, longestInfo = null, compact = false }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <DurationField label="Shortest" compact={compact} minutes={value.minimumMinutes} minutesPerDay={minutesPerDay} onChange={minimumMinutes => onChange({ minimumMinutes })} />
      <span className="pb-2 text-xs text-text-subtle">to</span>
      <DurationField label="Longest" compact={compact} info={longestInfo} minutes={value.maximumMinutes} minutesPerDay={minutesPerDay} onChange={maximumMinutes => onChange({ maximumMinutes })} />
    </div>
  );
}

function ActionEditor({ category, minutesPerDay, onChange, onDone }) {
  return (
    // Wide, the range shares the title's row, so no empty line sits above it. Every cell is placed
    // explicitly: an auto-placed cell would slip ahead of the ones pinned to a row.
    <div className="my-1 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 gap-y-3 rounded-control bg-tint/[0.025] py-3 pl-1 pr-1.5 @min-[36rem]:grid-cols-[6.75rem_minmax(0,1fr)_auto] @min-[36rem]:gap-x-0">
      <span className="col-start-1 row-start-1 self-center break-words text-[0.8125rem] font-semibold text-text-primary @min-[36rem]:self-end @min-[36rem]:pb-1.5 @min-[36rem]:pr-3">{category.name}</span>
      <div className="col-span-2 col-start-1 row-start-2 @min-[36rem]:col-span-1 @min-[36rem]:col-start-2 @min-[36rem]:row-start-1">
        <RangeFields value={category} minutesPerDay={minutesPerDay} onChange={onChange} />
      </div>
      <div className="col-start-2 row-start-1 self-center @min-[36rem]:col-start-3 @min-[36rem]:self-end @min-[36rem]:pb-0.5">
        <Button variant="ghost" size="sm" onClick={onDone}>Done</Button>
      </div>
      <label className="col-span-2 col-start-1 row-start-3 block @min-[36rem]:col-start-2 @min-[36rem]:row-start-2">
        <span className="mb-1.5 block text-xs font-medium text-text-muted">Which actions take this long</span>
        <ResizableTextarea storageKey="rules-time-guidance" value={category.guidance || ''} onChange={event => onChange({ guidance: event.target.value })} />
      </label>
    </div>
  );
}

function MoveEditor({ step, meta, minutesPerDay, onChange, onDone }) {
  const ways = step.ways || [];
  const setWay = (id, patch) => onChange(current => ({ ...current, ways: current.ways.map(way => way.id === id ? { ...way, ...patch } : way) }));
  const addWay = () => onChange(current => ({
    ...current,
    ways: [...(current.ways || []), { id: `way-${Date.now().toString(36)}`, when: '', minimumMinutes: current.minimumMinutes, maximumMinutes: current.maximumMinutes }]
  }));
  const removeWay = id => onChange(current => ({ ...current, ways: current.ways.filter(way => way.id !== id) }));
  return (
    <div className="my-1 flex flex-col gap-3.5 rounded-control bg-tint/[0.025] py-3 pl-1 pr-1.5">
      <div className="flex items-center gap-3">
        <StepMark icon={meta.icon} />
        <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-semibold text-text-primary">{meta.name} <span className="font-normal text-text-muted">{meta.of}</span></span>
        <Button variant="ghost" size="sm" onClick={onDone}>Done</Button>
      </div>
      <div className="flex flex-col gap-3.5 @min-[36rem]:pl-11">
        <RangeFields value={step} minutesPerDay={minutesPerDay} longestInfo={LONGEST_TIP} onChange={patch => onChange(current => ({ ...current, ...patch }))} />
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-[0.8125rem] font-semibold text-text-primary">Other ways to travel</span>
            <span className="text-xs text-text-subtle">The narrator uses one when the scene shows it.</span>
          </div>
          {ways.length > 0 && (
            <div className="divide-y divide-border-subtle rounded-control border border-border-subtle">
              {ways.map(way => (
                <div key={way.id} className="flex flex-wrap items-end gap-x-2.5 gap-y-2 px-3 py-2.5">
                  <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
                    <span className="text-xs font-medium text-text-muted">When</span>
                    <input
                      className="field-input h-8 px-2.5 text-[0.8125rem]"
                      value={way.when}
                      autoFocus={!way.when}
                      placeholder="Riding a horse, by car, with a travel spell"
                      onChange={event => setWay(way.id, { when: event.target.value })}
                    />
                  </label>
                  <RangeFields compact value={way} minutesPerDay={minutesPerDay} onChange={patch => setWay(way.id, patch)} />
                  <IconButton icon={X} size="sm" label="Remove this way" onClick={() => removeWay(way.id)} />
                </div>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={addWay}
            className="inline-flex h-7 w-fit items-center gap-1.5 whitespace-nowrap rounded-control border border-dashed border-border-default px-2.5 text-xs font-semibold text-text-secondary transition-colors hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />Add a way to travel
          </button>
        </div>
      </div>
    </div>
  );
}

function UnsizedWarning({ locations, onOpenEntity }) {
  const [open, setOpen] = useState(false);
  if (!locations.length) return null;
  const count = locations.length;
  return (
    <div className="mt-2 rounded-control border border-status-warning/25 bg-status-warning/[0.05] px-3 py-2.5 text-xs text-text-secondary">
      <div className="flex items-center gap-2.5">
        <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0 text-status-warning" />
        <span className="min-w-0 flex-1">{count} {count === 1 ? 'location has' : 'locations have'} no size. A move to or from {count === 1 ? 'it' : 'them'} is left to the narrator.</span>
        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(current => !current)}>{open ? 'Hide' : count === 1 ? 'Show it' : 'Show them'}</Button>
      </div>
      {open && (
        <div className="mt-2 flex flex-wrap gap-1.5 pl-6.5">
          {locations.map(location => onOpenEntity ? (
            <button
              key={location.id}
              type="button"
              data-tooltip="Open the sheet to set its size"
              onClick={() => onOpenEntity(location.id)}
              className="inline-flex h-6 max-w-full shrink-0 items-center whitespace-nowrap rounded-full border border-border-subtle bg-surface-hover/25 px-2 text-xs text-text-secondary transition-colors hover:border-accent/40 hover:bg-accent/10 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            >
              <span className="truncate">{location.canonicalName}</span>
            </button>
          ) : <RuleToken key={location.id}>{location.canonicalName}</RuleToken>)}
        </div>
      )}
    </div>
  );
}
