import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Sparkles, PenLine, Globe2, Brain, Plus, RefreshCw, Wrench, Drama, History, ChevronRight, ExternalLink, GitPullRequest } from 'lucide-react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import Logo, { Logotype } from '../../logo';
import { GLOBAL_WHATS_NEW, RELEASES } from './whatsNew';
import { CONTRIBUTORS, Monogram, pullUrl } from '../../features/settings/Contributors';
import heroBg from '../../../assets/whats-new-banner.jpg';
import winterHeroBg from '../../../assets/seasonal/whats-new-winter.webp';
import WhatsNewSnow from '../../features/seasonal/WhatsNewSnow';
import { useChristmas } from '../../features/seasonal/useChristmas';
import umweltLockup from '../../../assets/umwelt-lockup.svg';

const ICONS = { PenLine, Globe2, Brain, Sparkles, Drama, History };

const SECTION_META = {
  Added: { icon: Plus, color: 'var(--theme-status-success)' },
  Changed: { icon: RefreshCw, color: 'var(--theme-status-info)' },
  Fixed: { icon: Wrench, color: 'var(--theme-status-warning)' },
};

// The same seven stops as the Kallamo and Umwelt marks.
const SPECTRUM = 'linear-gradient(90deg, #9c27b0, #3b82f6 16%, #19ac9b 32%, #10b981 48%, #fbca2d 66%, #ff8c42 83%, #ff5f56)';

const GROUP_LINE_REM = 2.375;

// Bar plus its group line: anything scrolled into view lands below both.
const ANCHOR_OFFSET = 'scroll-mt-[6.5rem]';

const groupsOf = items => (Array.isArray(items) ? [[null, items]] : Object.entries(items));
const countOf = items => groupsOf(items).reduce((total, [, list]) => total + list.length, 0);
const KINDS = ['Added', 'Changed', 'Fixed'];
const countsOf = sections => Object.fromEntries(KINDS.map(name => [name, sections[name] ? countOf(sections[name]) : 0]));
const onlyKind = (counts, filter) => (filter === 'All' ? counts : { ...Object.fromEntries(KINDS.map(name => [name, 0])), [filter]: counts[filter] });
const totalOf = counts => counts.Added + counts.Changed + counts.Fixed;

const versionParts = version => String(version).split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
const compareVersions = (a, b) => {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};
// Dates are calendar days: parsed as local, so no timezone moves a release to the day before.
const formatDate = iso => {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
};

function CountLine({ counts, className = '' }) {
  return (
    <span className={`inline-flex flex-wrap gap-x-3 gap-y-1 ${className}`}>
      {KINDS.filter(name => counts[name] > 0).map(name => (
        <span key={name} className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-text-muted">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ background: SECTION_META[name].color }} />
          {name}
          <span className="tabular-nums text-text-secondary">{counts[name]}</span>
        </span>
      ))}
    </span>
  );
}

function ReleaseSections({ version, sections, filter }) {
  return Object.entries(sections).filter(([name]) => filter === 'All' || name === filter).map(([section, items], index) => {
    const meta = SECTION_META[section] || { icon: Sparkles, color: 'var(--app-accent)' };
    const SectionIcon = meta.icon;
    const total = countOf(items);
    return (
      <div key={section} className={index === 0 ? 'mt-2' : 'mt-[1.375rem]'}>
        <div className="mb-4 flex items-center gap-2 border-b border-border-subtle pb-2.5">
          <SectionIcon className="h-[0.9375rem] w-[0.9375rem]" style={{ color: meta.color }} aria-hidden="true" />
          <span className="text-[0.8125rem] font-bold text-text-primary">{section}</span>
          <span className="text-xs tabular-nums text-text-subtle">{total}</span>
        </div>
        <div className="flex flex-col gap-[1.375rem]">
          {groupsOf(items).map(([group, list]) => (
            <div
              key={group || section}
              data-wn-group={group || ''}
              data-wn-section={section}
              data-wn-version={version}
              data-wn-count={group ? list.length : total}
              className={ANCHOR_OFFSET}
            >
              {group && (
                <div className="mb-2.5 flex items-baseline gap-2">
                  <h4 className="text-[0.84375rem] font-semibold text-text-primary">{group}</h4>
                  <span className="text-xs tabular-nums text-text-subtle">{list.length}</span>
                </div>
              )}
              <Bullets items={list} />
            </div>
          ))}
        </div>
      </div>
    );
  });
}

// Sits inside the credited line's own box, so it reads as that line's footnote.
function Credit({ handle, pull }) {
  const index = CONTRIBUTORS.findIndex(person => person.handle === handle);
  const name = CONTRIBUTORS[index]?.name || handle;
  return (
    <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-tint/[0.06] pt-2 text-xs text-text-muted">
      <Monogram text={name} index={Math.max(index, 0)} className="h-5 w-5 text-[0.625rem]" />
      <span>Contributed by <span className="font-semibold text-text-primary">{name}</span></span>
      <a href={pullUrl(pull)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-md border border-border-default bg-surface-panel/70 px-1.5 py-px font-semibold tabular-nums text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"><GitPullRequest className="h-3 w-3" aria-hidden="true" />#{pull}<ExternalLink className="h-3 w-3" aria-hidden="true" /></a>
    </span>
  );
}

function Bullets({ items }) {
  return (
    <ul className="space-y-2">
      {items.map(item => {
        const text = typeof item === 'string' ? item : item.text;
        return (
          <li key={text} className={item.credit
            ? 'relative -mx-3 rounded-lg border border-tint/[0.07] bg-surface-inset/50 py-2.5 pl-[1.625rem] pr-3 text-[0.8125rem] leading-relaxed text-text-secondary before:absolute before:left-3 before:top-[1.125rem] before:h-1 before:w-1 before:rounded-full before:bg-tint/30'
            : 'relative pl-3.5 text-[0.8125rem] leading-relaxed text-text-secondary before:absolute before:left-0 before:top-[0.5625rem] before:h-1 before:w-1 before:rounded-full before:bg-tint/30'}>
            {text}
            {item.credit && <Credit {...item.credit} />}
          </li>
        );
      })}
    </ul>
  );
}

function HighlightRow({ highlight, first }) {
  const Icon = ICONS[highlight.icon] || Sparkles;
  return (
    <div className={`flex items-start gap-3.5 py-3.5 ${first ? '' : 'border-t border-border-subtle'}`}>
      <span
        aria-hidden="true"
        className="inline-flex h-[2.125rem] w-[2.125rem] shrink-0 items-center justify-center rounded-[0.625rem] text-accent"
        style={{ background: 'color-mix(in srgb, var(--app-accent) 10%, transparent)', boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--app-accent) 30%, transparent)' }}
      >
        <Icon className="h-[1.0625rem] w-[1.0625rem]" />
      </span>
      <div className="min-w-0">
        <span className="block text-[0.90625rem] font-semibold text-text-primary">{highlight.title}</span>
        <p className="mt-0.5 text-[0.8125rem] leading-relaxed text-text-muted">{highlight.text}</p>
      </div>
    </div>
  );
}

function Filter({ counts, value, onChange }) {
  const options = [['All', counts.Added + counts.Changed + counts.Fixed], ...Object.entries(counts)].filter(([, n]) => n > 0);
  return (
    <div role="tablist" aria-label="Show changes" className="inline-flex shrink-0 gap-0.5 rounded-[0.625rem] border border-tint/[0.06] bg-tint/[0.04] p-[3px]">
      {options.map(([label, n]) => {
        const active = label === value;
        return (
          <button
            key={label}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(label)}
            className={`inline-flex h-[1.625rem] items-center gap-1.5 whitespace-nowrap rounded-[0.4375rem] px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${active ? 'bg-tint/[0.09] text-text-primary' : 'text-text-muted hover:text-text-secondary'}`}
          >
            {label !== 'All' && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ background: SECTION_META[label]?.color }} />}
            {label}
            <span className={`font-medium tabular-nums ${active ? 'text-text-muted' : 'text-text-subtle'}`}>{n}</span>
          </button>
        );
      })}
    </div>
  );
}

export default function WhatsNewModal({ onClose, version = null, latest = false, focusLatest = false }) {
  const content = GLOBAL_WHATS_NEW;
  // A release newer than the running app (notes written ahead of a build) stays out.
  const releases = useMemo(() => RELEASES.filter(release => !version || compareVersions(release.version, version) <= 0), [version]);
  const latestRelease = latest ? releases.find(release => release.version === version) || null : null;
  const counts = useMemo(() => releases.reduce((sum, release) => {
    const own = countsOf(release.sections);
    return Object.fromEntries(KINDS.map(name => [name, sum[name] + own[name]]));
  }, Object.fromEntries(KINDS.map(name => [name, 0]))), [releases]);
  const minors = new Set(releases.map(release => versionParts(release.version).slice(0, 2).join('.')));
  const historyLabel = minors.size > 1 ? `${versionParts(releases[0].version)[0]}.x` : content.version;
  const umweltHighlights = content.highlights.filter(highlight => highlight.engine === 'umwelt');
  const otherHighlights = content.highlights.filter(highlight => highlight.engine !== 'umwelt');

  const [filter, setFilter] = useState('All');
  // One version open at a time: the patch someone just updated to, or the line's only release.
  const [openVersion, setOpenVersion] = useState(() => latestRelease?.version || (releases.length === 1 ? releases[0].version : null));
  const latestRef = useRef(null);

  // Opened from the title bar pill, the window starts on the patch it named.
  useEffect(() => {
    if (focusLatest && latestRef.current) latestRef.current.scrollIntoView({ block: 'start' });
  }, [focusLatest]);
  const snowing = useChristmas().on;
  const [stuck, setStuck] = useState(false);
  const [current, setCurrent] = useState(null);
  const scrollRef = useRef(null);
  const heroRef = useRef(null);
  const changesRef = useRef(null);
  const barRef = useRef(null);

  // The bar takes over once the hero leaves, and its second line names the group being read, so a
  // long list never needs a side column to say where you are.
  const track = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const top = scroller.scrollTop;
    setStuck(top > (heroRef.current?.offsetHeight || 0) - 56);
    // A group counts once it reaches the top quarter of what shows below the bar; measured, since both
    // rows scale with the app's text size.
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const barBottom = scroller.getBoundingClientRect().top + (barRef.current?.firstElementChild?.offsetHeight || 3.5 * rem) + GROUP_LINE_REM * rem;
    const line = barBottom + (scroller.getBoundingClientRect().bottom - barBottom) / 4;
    let found = null;
    const nodes = [...scroller.querySelectorAll('[data-wn-group]')];
    for (const node of nodes) {
      if (node.getBoundingClientRect().top <= line) found = node;
      else break;
    }
    setCurrent(found ? { version: found.dataset.wnVersion, section: found.dataset.wnSection, group: found.dataset.wnGroup, count: found.dataset.wnCount } : null);
  }, []);

  useEffect(() => { track(); }, [filter, openVersion, track]);

  const chooseFilter = (next) => {
    setFilter(next);
    // From the bar, the list restarts under it; from the heading, the reader is already there.
    if (stuck) requestAnimationFrame(() => changesRef.current?.scrollIntoView({ block: 'start' }));
  };

  const CurrentIcon = current ? SECTION_META[current.section]?.icon : null;

  return (
    <Modal onClose={onClose} size="xl" className="max-h-[86vh] !max-w-[50rem]">
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={barRef}
          aria-hidden={!stuck}
          className={`absolute inset-x-0 top-0 z-20 transition-opacity duration-200 ${stuck ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
          style={{ background: 'var(--theme-surface-panel)' }}
        >
          <div className="flex h-14 items-center gap-3 border-b border-border-subtle pl-6 pr-4">
            <Logo size={15} aria-hidden="true" />
            <span className="whitespace-nowrap text-[0.8125rem] font-semibold text-text-primary">What&apos;s new in {content.version}</span>
            <span className="flex-1" />
            <Filter counts={counts} value={filter} onChange={chooseFilter} />
            <button type="button" onClick={onClose} aria-label="Close" tabIndex={stuck ? 0 : -1} className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-text-muted transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
              <X className="h-4 w-4" />
            </button>
          </div>
          {current && (
            <div style={{ height: `${GROUP_LINE_REM}rem` }} className="flex items-center gap-2 border-b border-border-subtle px-7">
              {releases.length > 1 && (
                <>
                  <span className="text-[0.8125rem] font-semibold text-text-primary">{current.version}</span>
                  <ChevronRight className="h-3 w-3 text-text-subtle" aria-hidden="true" />
                </>
              )}
              {CurrentIcon && <CurrentIcon className="h-3.5 w-3.5" style={{ color: SECTION_META[current.section].color }} aria-hidden="true" />}
              {current.group ? (
                <>
                  <span className="text-xs text-text-muted">{current.section}</span>
                  <ChevronRight className="h-3 w-3 text-text-subtle" aria-hidden="true" />
                  <span className="truncate text-[0.8125rem] font-semibold text-text-primary">{current.group}</span>
                </>
              ) : (
                <span className="text-[0.8125rem] font-semibold text-text-primary">{current.section}</span>
              )}
              <span className="text-xs tabular-nums text-text-subtle">{current.count}</span>
            </div>
          )}
        </div>

        <div ref={scrollRef} onScroll={track} className="custom-scrollbar relative min-h-0 flex-1 overflow-y-auto">
          {/* A floor, not a height: a wrapped title grows the hero instead of running under the logo. */}
          <div ref={heroRef} className={`relative flex shrink-0 flex-col px-7 pt-5 ${snowing ? 'min-h-[15.625rem] pb-[2.125rem] [@media(max-height:760px)]:min-h-[12.25rem]' : 'min-h-[14.75rem] overflow-hidden pb-[1.125rem] [@media(max-height:760px)]:min-h-[11.25rem]'}`}>
            {/* The well sits near the top right; anchoring high keeps its crossbeam in frame. */}
            <img src={snowing ? winterHeroBg : heroBg} alt="" className="absolute inset-0 h-full w-full object-cover object-[center_15%]" />
            <div aria-hidden="true" className="absolute inset-0" style={{ background: 'linear-gradient(to top, var(--theme-surface-panel) 0%, color-mix(in srgb, var(--theme-surface-panel) 60%, transparent) 52%, color-mix(in srgb, var(--theme-surface-panel) 15%, transparent) 100%)' }} />
            {/* Keeps the logo legible over the bright sky at the top of the painting. */}
            <div aria-hidden="true" className="absolute inset-x-0 top-0 h-20" style={{ background: 'linear-gradient(to bottom, color-mix(in srgb, var(--theme-surface-panel) 55%, transparent), transparent)' }} />
            {snowing && <WhatsNewSnow />}
            <div className="relative flex items-center gap-3.5 self-start drop-shadow-[0_2px_8px_rgba(0,0,0,0.55)]">
              <Logo size={34} aria-hidden="true" />
              <Logotype height={26} className="mt-1.5 text-white" aria-label="Kallamo" />
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              tabIndex={stuck ? -1 : 0}
              className="absolute right-3.5 top-3.5 z-10 inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-text-secondary backdrop-blur-sm transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              style={{ background: 'color-mix(in srgb, var(--theme-shade) 30%, transparent)' }}
            >
              <X className="h-4 w-4" />
            </button>
            <div className="relative z-[3] mt-auto pt-4">
              <span className="block text-[0.71875rem] font-bold uppercase tracking-[0.14em] text-accent">What&apos;s new · {content.version}</span>
              <h2 className="mt-2 text-balance text-[1.75rem] font-bold leading-tight text-text-primary">{content.title}</h2>
            </div>
          </div>

          <div className="px-7 pb-7 pt-[1.375rem]">
            <div className="mb-[1.375rem] space-y-3">
              {content.intro.map(paragraph => <p key={paragraph} className="text-[0.90625rem] leading-relaxed text-text-secondary">{paragraph}</p>)}
            </div>

            {umweltHighlights.length > 0 && (
              <section aria-label="Umwelt" className="relative overflow-hidden rounded-[0.875rem] border border-tint/[0.07] bg-tint/[0.025] px-[1.125rem] pb-1 pt-4">
                <span aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 opacity-85" style={{ background: SPECTRUM }} />
                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 pb-1">
                  <img src={umweltLockup} alt="Umwelt" className="block h-[1.1875rem] w-auto" />
                  <span className="hidden flex-1 sm:block" />
                  <span className="text-xs text-text-muted">What happened, and who knows it.</span>
                </div>
                {umweltHighlights.map((highlight, index) => <HighlightRow key={highlight.title} highlight={highlight} first={index === 0} />)}
              </section>
            )}

            {otherHighlights.length > 0 && (
              <div className={umweltHighlights.length ? 'mt-1.5' : ''}>
                {otherHighlights.map((highlight, index) => <HighlightRow key={highlight.title} highlight={highlight} first={index === 0} />)}
              </div>
            )}

            <div ref={changesRef} className={`mt-[1.875rem] flex flex-wrap items-center gap-3.5 ${ANCHOR_OFFSET}`}>
              <h3 className="flex-1 whitespace-nowrap text-[1.0625rem] font-bold text-text-primary">Everything in {historyLabel}</h3>
              <Filter counts={counts} value={filter} onChange={chooseFilter} />
            </div>

            <div className="mt-1.5 border-b border-border-subtle">
              {releases.map(release => {
                const shown = onlyKind(countsOf(release.sections), filter);
                const empty = totalOf(shown) === 0;
                const isLatest = release === latestRelease;
                const open = !empty && openVersion === release.version;
                const onClick = () => setOpenVersion(prev => (prev === release.version ? null : release.version));
                return (
                  <div key={release.version} ref={isLatest ? latestRef : undefined} className={ANCHOR_OFFSET}>
                    <button
                      type="button"
                      onClick={onClick}
                      disabled={empty}
                      aria-expanded={open}
                      className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-subtle px-1 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 ${empty ? 'cursor-default opacity-45' : 'cursor-pointer hover:bg-tint/[0.025]'}`}
                    >
                      <ChevronRight className={`h-[0.9375rem] w-[0.9375rem] shrink-0 text-text-muted transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
                      <span className="min-w-[2.75rem] text-sm font-bold text-text-primary">{release.version}</span>
                      <span className="text-[0.78125rem] text-text-subtle">{formatDate(release.date)}</span>
                      {isLatest && <span className="inline-flex h-5 items-center rounded-md px-2 text-[0.65625rem] font-bold uppercase tracking-[0.1em] text-accent" style={{ background: 'color-mix(in srgb, var(--app-accent) 12%, transparent)' }}>Latest</span>}
                      <span className="flex-1" />
                      <CountLine counts={shown} className="max-sm:basis-full max-sm:pl-[1.6875rem]" />
                    </button>
                    {open && (
                      <div className="pb-5 pl-[1.6875rem] pr-1">
                        <ReleaseSections version={release.version} sections={release.sections} filter={filter} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-border-subtle py-3.5 pl-7 pr-5">
        <span className="caption mr-auto">Thanks for creating with Kallamo.</span>
        <Button icon={Sparkles} onClick={onClose}>Let&apos;s go</Button>
      </div>
    </Modal>
  );
}
