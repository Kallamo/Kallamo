import { useEffect, useMemo, useState } from 'react';
import { useRef } from 'react';
import type { ComponentType } from 'react';
import { BookCheck, CalendarDays, Infinity as InfinityIcon, Lock, MoreHorizontal, Package, Pencil, Plus, Quote, Search, Trash2, Users, X } from 'lucide-react';
import SegmentedControl from '../../components/ui/SegmentedControl';
import { DialogSection } from '../configuration/ConfigParts';
import { meta } from './worldbuildConfig';
import SEEDED_BY from '../../../shared/seed-provenance.json';
import Menu, { MenuItem, MenuSeparator } from '../../components/ui/Menu';
import IconButton from '../../components/ui/IconButton';
import EntityTag from './EntityTag';
import WorldDateInput, { formatWorldDate } from './WorldDateInput';
import { AiGlyph, OccurrencesGlyph } from '../../components/ui/glyphs';
import Button from '../../components/ui/Button';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import Modal from '../../components/ui/Modal';
import SearchableSelect from '../../components/ui/SearchableSelect';
import type { Toast, WorldbuildApi, WorldbuildEntity, WorldbuildFact } from './worldbuildTypes';

const INPUT = 'wb-input field-input px-3 py-2 text-sm';

type SourceFilter = 'all' | 'manual' | 'narrative' | 'managed';

const SOURCE_FILTERS: Array<{ id: SourceFilter; label: string; icon?: ComponentType<{ className?: string }> }> = [
  { id: 'all', label: 'All' },
  { id: 'manual', label: 'By you', icon: Pencil },
  { id: 'narrative', label: 'From the story', icon: AiGlyph },
  { id: 'managed', label: 'From events', icon: OccurrencesGlyph },
];

const TAGS_SHOWN = 5;
const LONG_STATEMENT = 260;

type Calendar = Record<string, any> | null;
type WorldDay = NonNullable<WorldbuildFact['occurredOn']>;

// One number per story day, so facts from any era sort along the same line.
function storyOrdinal(calendar: Calendar, day: WorldDay): number {
  const era = calendar?.eras?.find((item: any) => item.id === day.eraId);
  const year = era?.direction === 'backward' ? Number(era.offset || 0) - (day.year - 1) : Number(era?.offset || 0) + (day.year - 1);
  return year * 10000 + day.month * 100 + day.day;
}

function monthLabel(calendar: Calendar, day: WorldDay): string {
  const month = calendar?.months?.[day.month - 1]?.name || `Month ${day.month}`;
  const era = calendar?.eras?.find((item: any) => item.id === day.eraId)?.shortName;
  return `${month} ${day.year}${era ? ` ${era}` : ''}`;
}

// Latest story day first, in runs of one story month; facts nobody dated close the list.
function byStoryMonth(facts: WorldbuildFact[], calendar: Calendar): Array<{ key: string; label: string; facts: WorldbuildFact[] }> {
  const dated = calendar ? facts.filter(fact => fact.occurredOn) : [];
  const undated = calendar ? facts.filter(fact => !fact.occurredOn) : facts;
  const groups: Array<{ key: string; label: string; facts: WorldbuildFact[] }> = [];
  for (const fact of [...dated].sort((a, b) => storyOrdinal(calendar, b.occurredOn!) - storyOrdinal(calendar, a.occurredOn!))) {
    const day = fact.occurredOn!;
    const key = `${day.eraId}-${day.year}-${day.month}`;
    const last = groups[groups.length - 1];
    if (last?.key === key) last.facts.push(fact);
    else groups.push({ key, label: monthLabel(calendar, day), facts: [fact] });
  }
  if (undated.length) groups.push({ key: 'undated', label: calendar ? 'No story day' : 'All facts', facts: undated });
  return groups;
}

function recordedOn(fact: WorldbuildFact): string {
  const date = new Date(fact.appliedAt || fact.position.timestamp || '');
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

function matchesFilter(fact: WorldbuildFact, filter: SourceFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'managed') return Boolean(fact.managed);
  return !fact.managed && fact.source === filter;
}

export default function WorldbuildFactsRegistry({
  workspaceId, entities, api, showToast, calendar = null, clock = null, onCountChanged,
}: {
  workspaceId: string;
  calendar?: Calendar;
  clock?: Record<string, any> | null;
  entities: WorldbuildEntity[];
  api: WorldbuildApi;
  showToast: Toast;
  onCountChanged?(count: number): void;
}) {
  const [facts, setFacts] = useState<WorldbuildFact[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<{
    existing?: WorldbuildFact;
    title: string;
    statement: string;
    relatedEntityIds: string[];
    occurredOn: WorldDay | null;
  } | null>(null);
  const [deleting, setDeleting] = useState<WorldbuildFact | null>(null);
  const [holdersOf, setHoldersOf] = useState<WorldbuildFact | null>(null);
  const [filter, setFilter] = useState<SourceFilter>('all');
  const names = useMemo(() => new Map(entities.map(entity => [entity.id, entity.canonicalName])), [entities]);
  const types = useMemo(() => new Map(entities.map(entity => [entity.id, entity.type])), [entities]);

  const load = async () => {
    setLoading(true);
    try {
      const result = await api.listWorldbuildFacts(workspaceId);
      if (!result.success) throw new Error(result.error || 'Could not load Facts.');
      const next = result.facts || [];
      setFacts(next);
      onCountChanged?.(next.length);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not load Facts.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [workspaceId]);

  const visible = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return [...facts]
      .reverse()
      .filter(fact => matchesFilter(fact, filter))
      .filter(fact => !normalized || [
        fact.title,
        fact.statement,
        ...fact.relatedEntityIds.map(id => names.get(id) || ''),
      ].some(value => value.toLocaleLowerCase().includes(normalized)));
  }, [facts, filter, names, query]);

  const counts = useMemo(() => ({
    all: facts.length,
    manual: facts.filter(fact => matchesFilter(fact, 'manual')).length,
    narrative: facts.filter(fact => matchesFilter(fact, 'narrative')).length,
    managed: facts.filter(fact => matchesFilter(fact, 'managed')).length,
  }), [facts]);

  const entityOptions = useMemo(() => entities
    .filter(entity => entity.status !== 'proposed')
    .map(entity => ({
      id: entity.id,
      label: entity.canonicalName,
      aliases: entity.aliases,
      group: entity.type.replace(/s$/, ''),
    })), [entities]);

  const today: WorldDay | null = clock ? { eraId: String(clock.eraId), year: Number(clock.year), month: Number(clock.month), day: Number(clock.day) } : null;
  // A new fact is true from today in the story; the author can move it or clear it.
  const startAdd = () => setEditor({ title: '', statement: '', relatedEntityIds: [], occurredOn: calendar ? today : null });
  const startEdit = (fact: WorldbuildFact) => setEditor({
    existing: fact,
    title: fact.title,
    statement: fact.statement,
    relatedEntityIds: fact.relatedEntityIds,
    occurredOn: fact.occurredOn ?? null,
  });

  const save = async () => {
    if (!editor) return;
    setSaving(true);
    try {
      const result = await api.saveWorldbuildFact({
        workspaceId,
        existingId: editor.existing?.id,
        entry: {
          title: editor.title.trim(),
          statement: editor.statement.trim(),
          relatedEntityIds: editor.relatedEntityIds,
          occurredOn: editor.occurredOn,
        },
      });
      if (!result.success) throw new Error(result.error || 'Could not save the Fact.');
      const next = result.facts || [];
      setFacts(next);
      onCountChanged?.(next.length);
      setEditor(null);
      showToast('Fact saved.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not save the Fact.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setSaving(true);
    try {
      const result = await api.deleteWorldbuildFact({ workspaceId, factId: deleting.id });
      if (!result.success) throw new Error(result.error || 'Could not remove the Fact.');
      const next = result.facts || [];
      setFacts(next);
      onCountChanged?.(next.length);
      setDeleting(null);
      showToast('Fact retracted.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not remove the Fact.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold text-text-primary">Facts <span className="text-base font-medium tabular-nums text-text-subtle">{facts.length || ''}</span></h1>
          <p className="caption mt-1 max-w-xl">What is objectively true in this world. Characters may not know it, or believe otherwise.</p>
        </div>
        <Button icon={Plus} onClick={startAdd} className="self-start sm:self-auto">Add fact</Button>
      </header>
      <section className="ws-card overflow-hidden rounded-card border border-border-default bg-surface-panel-muted/60 backdrop-blur-md">
        <div className="@container flex flex-col gap-2.5 border-b border-border-subtle px-4 py-3 md:flex-row md:items-center md:justify-between">
          <div className="relative min-w-0 flex-1 md:max-w-xs">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-subtle" />
            <input value={query} onChange={event => setQuery(event.target.value)} aria-label="Search facts" placeholder="Search facts or who they are about" className={`${INPUT} pl-9 ${query ? 'pr-9' : ''}`} />
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-text-subtle transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"><X aria-hidden="true" className="h-3.5 w-3.5" /></button>
            )}
          </div>
          <div className="custom-scrollbar -mx-1 overflow-x-auto px-1 md:mx-0 md:px-0">
            <div role="group" aria-label="Filter facts by source" className="inline-flex shrink-0 gap-1 rounded-control border border-border-default bg-surface-input p-1">
              {SOURCE_FILTERS.map(option => {
                const Icon = option.icon;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={filter === option.id}
                    data-tooltip={Icon ? option.label : undefined}
                    onClick={() => setFilter(option.id)}
                    className={`inline-flex min-h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-semibold transition-colors duration-200 ease-standard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${filter === option.id ? 'bg-surface-hover text-text-primary ring-1 ring-inset ring-border-strong' : counts[option.id] ? 'text-text-muted hover:text-text-primary' : 'text-text-disabled hover:text-text-muted'}`}
                  >
                    {Icon && <Icon aria-hidden="true" className="h-3.5 w-3.5" />}
                    {/* Short of room beside the search, a source keeps its icon and count and names itself in the tooltip. */}
                    <span className={Icon ? '@max-[46rem]:sr-only' : ''}>{option.label}</span>
                    <span className="tabular-nums opacity-60">{counts[option.id]}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="px-4 pb-2">
          {loading && (
            <div className="space-y-4 py-4" aria-hidden="true">
              {[0, 1, 2].map(index => (
                <div key={index} className="flex gap-3.5">
                  <span className="h-7 w-7 shrink-0 animate-pulse rounded-control bg-surface-hover/50" />
                  <span className="flex-1 space-y-2">
                    <span className="block h-3 w-2/5 animate-pulse rounded bg-surface-hover/60" />
                    <span className="block h-2.5 w-11/12 animate-pulse rounded bg-surface-hover/40" />
                  </span>
                </div>
              ))}
            </div>
          )}
          {!loading && !facts.length && (
            <div className="my-4 flex flex-col items-center rounded-card border border-dashed border-border-subtle px-6 py-10 text-center">
              <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-control border border-border-subtle bg-surface-hover/30 text-kind-fact"><BookCheck aria-hidden="true" className="h-5 w-5" /></span>
              <span className="text-sm font-semibold text-text-primary">Add the first fact</span>
              <span className="caption mt-1 max-w-md">Truths for the whole world. Not what a character knows or believes.</span>
              <Button size="sm" icon={Plus} onClick={startAdd} className="mt-4">Add fact</Button>
            </div>
          )}
          {!loading && facts.length > 0 && !visible.length && (
            <p className="py-10 text-center text-sm text-text-subtle">
              {query ? <>No facts match “{query}”. </> : 'No facts here yet. '}
              {query && <button type="button" onClick={() => setQuery('')} className="font-medium text-text-secondary underline-offset-2 hover:text-text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">Clear search</button>}
            </p>
          )}
          {!loading && byStoryMonth(visible, calendar).map(group => (
            <section key={group.key} aria-label={group.label}>
              <h3 className="flex items-center gap-2.5 pb-1 pt-4">
                <span className="whitespace-nowrap text-[0.6875rem] font-semibold uppercase tracking-wider text-text-muted">{group.label}</span>
                <span className="text-[0.6875rem] tabular-nums text-text-disabled">{group.facts.length}</span>
                <span aria-hidden="true" className="h-px flex-1 bg-border-subtle" />
              </h3>
              <div className="divide-y divide-border-subtle">
                {group.facts.map(fact => (
                  <FactCard
                    key={fact.id}
                    fact={fact}
                    names={names}
                    types={types}
                    calendar={calendar}
                    onEdit={() => startEdit(fact)}
                    onDelete={() => setDeleting(fact)}
                    onWhoKnows={() => setHoldersOf(fact)}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </section>

      {editor && (
        <Modal onClose={() => setEditor(null)} size="lg" title={editor.existing ? 'Edit fact' : 'Add fact'} subtitle="Only what is true in the world, whoever knows it" icon={BookCheck} iconClassName="text-kind-fact" closeOnOverlay={!saving} closeOnEsc={!saving}>
          <div className="custom-scrollbar flex max-h-[72vh] flex-col gap-5 overflow-y-auto px-5 pb-5 pt-1">
            {editor.existing && <FactOrigin fact={editor.existing} calendar={calendar} onWhoKnows={() => setHoldersOf(editor.existing!)} />}
            <DialogSection icon={Quote} title="What is true">
              <Field label="Title">
                <input autoFocus className={INPUT} value={editor.title} onChange={event => setEditor({ ...editor, title: event.target.value })} placeholder="The northern gate is sealed" />
              </Field>
              <Field label="Statement">
                <textarea className={`${INPUT} min-h-24 resize-y leading-relaxed`} value={editor.statement} onChange={event => setEditor({ ...editor, statement: event.target.value })} placeholder="What is true, in a sentence or two." />
              </Field>
            </DialogSection>
            {calendar && (
              <DialogSection
                icon={CalendarDays}
                title="When it became true"
                aside={<SegmentedControl label="When it became true" value={editor.occurredOn ? 'since' : 'always'} onChange={(value: string) => setEditor({ ...editor, occurredOn: value === 'always' ? null : editor.occurredOn || today || firstCalendarDay(calendar) })} options={[{ value: 'always', label: 'Always', icon: InfinityIcon }, { value: 'since', label: 'Since a day', icon: CalendarDays }]} />}
              >
                {editor.occurredOn ? (
                  <>
                    {/* The date keeps its full width on one line; where the story is now sits beside it when there is room. */}
                    <div className="flex flex-wrap items-center gap-2">
                      <WorldDateInput className="w-full max-w-[24rem]" calendar={calendar} value={editor.occurredOn} seedValue={today} allowClear={false} onChange={value => setEditor({ ...editor, occurredOn: value ? { eraId: String(value.eraId), year: Number(value.year), month: Number(value.month), day: Number(value.day) } : null })} label="True since" emptyLabel="Set the day" />
                      {today && !sameDay(editor.occurredOn, today) && <Button variant="ghost" size="sm" className="shrink-0 whitespace-nowrap" onClick={() => setEditor({ ...editor, occurredOn: today })}>Today in the story</Button>}
                    </div>
                    <p className="caption">The story day it became true. Before it, nobody can have known it.</p>
                  </>
                ) : (
                  <p className="caption">Always true. It holds on every day of the story, before and after it starts.</p>
                )}
              </DialogSection>
            )}
            <DialogSection icon={Users} title="About">
              <SearchableSelect
                multiple
                values={editor.relatedEntityIds}
                onChange={(relatedEntityIds: string[]) => setEditor({ ...editor, relatedEntityIds })}
                options={entityOptions}
                placeholder="Who or what it concerns"
              />
            </DialogSection>
          </div>
          <footer className="flex items-center gap-2 border-t border-border-subtle px-5 py-4">
            <span className="min-w-0 flex-1 truncate text-xs text-text-subtle">{!editor.title.trim() ? 'Give it a title to save' : !editor.statement.trim() ? 'Say what is true to save' : !calendar ? 'This world has no calendar, so facts carry no day' : ''}</span>
            {editor.existing && <Button variant="ghost" icon={Trash2} className="text-status-danger hover:text-status-danger" onClick={() => { const fact = editor.existing!; setEditor(null); setDeleting(fact); }} disabled={saving}>Retract</Button>}
            <Button variant="ghost" onClick={() => setEditor(null)} disabled={saving}>Cancel</Button>
            <Button onClick={save} loading={saving} disabled={!editor.title.trim() || !editor.statement.trim()}>{editor.existing ? 'Save' : 'Add fact'}</Button>
          </footer>
        </Modal>
      )}

      {holdersOf && <FactHolders workspaceId={workspaceId} api={api} fact={holdersOf} types={types} onClose={() => setHoldersOf(null)} />}

      {deleting && (
        <ConfirmDialog
          tone="danger"
          title="Retract fact"
          message={<>Retract <strong className="text-text-primary">“{deleting.title}”</strong> from the current canon? Its prior record remains in narrative history.</>}
          actions={[
            { label: 'Cancel', variant: 'ghost', onClick: () => setDeleting(null) },
            { label: 'Retract', variant: 'danger', loading: saving, autoFocus: true, onClick: remove },
          ]}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

function FactCard({ fact, names, types, calendar, onEdit, onDelete, onWhoKnows }: {
  fact: WorldbuildFact;
  names: Map<string, string>;
  types: Map<string, string>;
  calendar: Calendar;
  onEdit(): void;
  onDelete(): void;
  onWhoKnows(): void;
}) {
  const [open, setOpen] = useState(false);
  const [allTags, setAllTags] = useState(false);
  // Only the story and events get colour; what you or Kallamo wrote stays quiet.
  const origin = fact.managed
    ? { label: 'From an event', icon: OccurrencesGlyph, tone: 'border-entity-event/30 bg-entity-event/10 text-entity-event' }
    : fact.source === 'narrative'
      ? { label: 'From the story', icon: AiGlyph, tone: 'border-entity-event/30 bg-entity-event/10 text-entity-event' }
      : fact.by === 'kallamo'
        ? { label: SEEDED_BY.label, icon: Package, tone: 'border-border-subtle bg-surface-hover/30 text-text-muted' }
        : { label: 'Written by you', icon: Pencil, tone: 'border-border-subtle bg-surface-hover/30 text-text-muted' };
  const OriginIcon = origin.icon;
  const long = fact.statement.length > LONG_STATEMENT;
  const tags = allTags ? fact.relatedEntityIds : fact.relatedEntityIds.slice(0, TAGS_SHOWN);
  const hidden = fact.relatedEntityIds.length - tags.length;
  return (
    <article className="flex gap-3.5 py-3.5">
      <span data-tooltip={origin.label} aria-label={origin.label} className={`mt-px flex h-7 w-7 shrink-0 items-center justify-center rounded-control border ${origin.tone}`}>
        <OriginIcon aria-hidden="true" className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-3">
          <h2 className="min-w-0 flex-1 text-[0.9375rem] font-semibold leading-snug text-text-primary">{fact.title}</h2>
          {calendar && fact.occurredOn
            ? <span data-tooltip={recordedOn(fact) ? `Written down ${recordedOn(fact)}` : undefined} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs tabular-nums text-text-subtle"><CalendarDays aria-hidden="true" className="h-3 w-3" />{formatWorldDate(calendar, fact.occurredOn)}</span>
            : !calendar && recordedOn(fact) ? <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-text-subtle" data-tooltip="Written down on this day. Set up the world calendar to date facts in the story.">{recordedOn(fact)}</span> : null}
        </div>
        {fact.statement && (
          <p className={`mt-1 whitespace-pre-wrap text-sm leading-relaxed text-text-secondary ${long && !open ? 'line-clamp-2' : ''}`}>{fact.statement}</p>
        )}
        {long && (
          <button type="button" onClick={() => setOpen(value => !value)} className="mt-1 whitespace-nowrap text-xs font-medium text-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">{open ? 'Show less' : 'Show more'}</button>
        )}
        {fact.relatedEntityIds.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {tags.map(id => <EntityTag key={id} name={names.get(id) || 'Unknown entity'} type={types.get(id)} />)}
            {hidden > 0 && (
              <button type="button" onClick={() => setAllTags(true)} aria-label={`Show ${hidden} more`} className="inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-full border border-border-subtle bg-surface-hover/30 px-2.5 text-xs font-medium tabular-nums text-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">+{hidden}</button>
            )}
          </div>
        )}
      </div>
      {!fact.managed
        ? <FactActions title={fact.title} onEdit={onEdit} onDelete={onDelete} onWhoKnows={onWhoKnows} />
        : (
          <span className="flex shrink-0 items-start">
            <IconButton icon={Users} size="sm" label={`Who knows ${fact.title}`} onClick={onWhoKnows} className="-mt-1" />
            <span data-tooltip="Owned by its event. Change it there." className="flex h-8 w-8 shrink-0 items-center justify-center text-text-subtle"><Lock aria-label="Owned by its event" className="h-3.5 w-3.5" /></span>
          </span>
        )}
    </article>
  );
}

function FactActions({ title, onEdit, onDelete, onWhoKnows }: { title: string; onEdit(): void; onDelete(): void; onWhoKnows(): void }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <IconButton ref={anchorRef} icon={MoreHorizontal} size="sm" label={`Actions for ${title}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)} className="-mt-1" />
    <Menu anchorRef={anchorRef} open={open} onClose={() => setOpen(false)} label="Fact actions" className="w-44">
      <MenuItem icon={Pencil} label="Edit" onSelect={() => { setOpen(false); onEdit(); }} />
      <MenuItem icon={Users} label="Who knows this" onSelect={() => { setOpen(false); onWhoKnows(); }} />
      <MenuSeparator />
      <MenuItem icon={Trash2} label="Retract" danger onSelect={() => { setOpen(false); onDelete(); }} />
    </Menu>
  </>;
}

function sameDay(a: WorldDay, b: WorldDay): boolean {
  return String(a.eraId) === String(b.eraId) && a.year === b.year && a.month === b.month && a.day === b.day;
}

// With no story clock yet, Since a day starts on the first day of the calendar.
function firstCalendarDay(calendar: Calendar): WorldDay {
  return { eraId: String(calendar?.eras?.[0]?.id ?? ''), year: 1, month: 1, day: 1 };
}

/** Where an existing fact came from and the day it holds from, with who knows it a click away. */
function FactOrigin({ fact, calendar, onWhoKnows }: { fact: WorldbuildFact; calendar: Calendar; onWhoKnows(): void }) {
  const origin = fact.source === 'narrative'
    ? { label: 'From the story', icon: AiGlyph }
    : fact.by === 'kallamo' ? { label: SEEDED_BY.label, icon: Package } : { label: 'Written by you', icon: Pencil };
  const OriginIcon = origin.icon;
  const written = recordedOn(fact);
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-text-muted">
      <OriginIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="whitespace-nowrap">{origin.label}</span>
      {written && <><span aria-hidden="true" className="text-text-disabled">·</span><span className="truncate tabular-nums" data-tooltip={calendar ? 'The day it was written down, outside the story' : undefined}>{written}</span></>}
      <span className="flex-1" />
      <Button variant="subtle" size="sm" icon={Users} className="shrink-0 whitespace-nowrap" onClick={onWhoKnows}>Who knows this</Button>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1.5 block text-xs font-medium text-text-muted">{label}</span>{children}{hint && <span className="caption mt-1.5 block">{hint}</span>}</label>;
}

const HOLDING_LABEL: Record<string, string> = { knowledge: 'Knows it', observation: 'Saw it', belief: 'Believes it' };

/** Who holds a fact: who knows it, saw it or believes it, as their own Knowledge says. */
function FactHolders({ workspaceId, api, fact, types, onClose }: {
  workspaceId: string; api: WorldbuildApi; fact: WorldbuildFact; types: Map<string, string>; onClose(): void;
}) {
  const [holders, setHolders] = useState<Array<{ subjectId: string; name: string; kind: string; negated: boolean }> | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api.listWorldbuildFactHolders(workspaceId, fact.id).then(result => {
      if (!live) return;
      if (result.success) setHolders(result.holders || []);
      else setError(result.error || 'Could not read who knows it.');
    }).catch(cause => { if (live) setError(cause instanceof Error ? cause.message : 'Could not read who knows it.'); });
    return () => { live = false; };
  }, [api, workspaceId, fact.id]);
  return (
    <Modal onClose={onClose} size="md" title="Who knows this" subtitle={fact.title} icon={Users} iconClassName="text-text-secondary">
      <div className="custom-scrollbar max-h-[60vh] overflow-y-auto px-5 py-4">
        {error && <p className="text-xs text-status-danger">{error}</p>}
        {!holders && !error && (
          <div className="space-y-3" aria-hidden="true">
            {[0, 1, 2].map(index => <span key={index} className="block h-4 w-2/3 animate-pulse rounded bg-surface-hover/50" />)}
          </div>
        )}
        {holders && !holders.length && (
          <div className="flex flex-col items-center gap-1.5 py-6 text-center">
            <span className="text-sm font-semibold text-text-primary">No one holds it yet</span>
            <span className="caption max-w-xs">It is true in the world. Add it to someone's Knowledge when they learn it.</span>
          </div>
        )}
        {holders && holders.length > 0 && (
          <ul className="divide-y divide-border-subtle overflow-hidden rounded-control border border-border-subtle">
            {holders.map(holder => (
              <li key={holder.subjectId} className="flex min-h-10 items-center gap-2.5 px-3 py-2">
                <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${meta(types.get(holder.subjectId) || 'Characters').dot}`} />
                <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-text-primary">{holder.name}</span>
                <span className={`shrink-0 whitespace-nowrap text-xs ${holder.negated ? 'text-status-warning' : 'text-text-muted'}`}>{holder.negated ? 'Believes it is false' : HOLDING_LABEL[holder.kind] || 'Knows it'}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
