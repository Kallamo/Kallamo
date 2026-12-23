import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import Tooltip from '../../components/ui/Tooltip';
import kofiCup from '../../../assets/kofi-cup.png';
import { KOFI_URL } from '../workspaces/KofiButton';

// Shipped with the app so About works offline.
// The total includes supporters who prefer not to be named, so it can exceed the lists.
const SUPPORTERS = {
  total: 1,
  patrons: [],
  backers: [],
};

const BACKERS_FOLDED_AT = 15;
const QUIET_SUPPORT = 'Not every supporter wants to be credited. Everyone has the right to support quietly if they prefer.';

const MAIN_SAIL = (
  <>
    <path d="M10 5.6h7.6c2.6 2.82 2.71 6.39.65 9.4q-2.95-1.5-9.1 0c2.53-3.01 2.53-6.58.85-9.4z" />
    <rect x="8.95" y="4.7" width="9.5" height="1.25" rx=".5" />
  </>
);

function ShipIcon({ className }) {
  const gap = useId();
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <mask id={gap} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <path fill="#fff" d="M0 0h24v24H0z" />
        <g fill="#000" stroke="#000" strokeWidth="1.2" strokeLinejoin="round">{MAIN_SAIL}</g>
      </mask>
      <g opacity=".5" mask={`url(#${gap})`}>
        <path d="M7.03 4.2h1.3V17h-1.3z" />
        <path d="M4.29 7h5.79c2 2.34 2.09 5.3.65 7.8q-2.45-1.5-7.29 0c1.96-2.5 1.96-5.46.85-7.8z" />
        <rect x="3.24" y="6.1" width="7.7" height="1.25" rx=".5" />
      </g>
      <path d="M13.85.4h1.3V17h-1.3z" />
      <path d="M15 .4c1.7 0 3 .7 5.4.1l-1.2 1.65 1.3 1.65c-2.4.6-3.8-.1-5.5-.1z" />
      {MAIN_SAIL}
      <path d="M1.4 13.5l2.9 2.7h14.9l4.3-2.2c-.9 4.8-3.2 8.6-7 8.6H7.2c-3.5 0-5.5-4-5.8-9.1z" />
    </svg>
  );
}

function CompassIcon({ className }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path fillRule="evenodd" d="M12 1.2a10.8 10.8 0 1 0 0 21.6 10.8 10.8 0 0 0 0-21.6zm0 2.3a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17z" />
      <path d="M17.5 6.5l-3.3 7.7-4.4-4.4z" />
      <path d="M6.5 17.5l3.3-7.7 4.4 4.4z" opacity=".5" />
    </svg>
  );
}

const TIERS = {
  patrons: {
    title: 'Patrons',
    color: 'var(--color-patron)',
    Icon: ShipIcon,
    iconSize: 'h-[1.6875rem] w-[1.6875rem]',
    grid: 'grid-cols-2 gap-x-5 gap-y-3.5',
    person: 'gap-[0.6875rem] text-[0.9375rem] font-semibold',
    named: 'text-text-primary',
    monogram: 'h-8 w-8 text-[0.8125rem]',
  },
  backers: {
    title: 'Backers',
    color: 'var(--color-backer)',
    Icon: CompassIcon,
    iconSize: 'h-[1.8125rem] w-[1.8125rem]',
    grid: 'grid-cols-3 gap-x-5 gap-y-[0.6875rem]',
    person: 'gap-[0.5625rem] text-[0.8125rem] font-medium',
    named: 'text-text-secondary',
    monogram: 'h-6 w-6 text-[0.65625rem]',
  },
};

const tinted = color => ({
  background: `color-mix(in srgb, ${color} 16%, transparent)`,
  color: `color-mix(in srgb, ${color} 55%, #fff)`,
  boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 35%, transparent)`,
});

function Name({ children }) {
  const ref = useRef(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    const observer = new ResizeObserver(() => setCut(node.scrollWidth > node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, [children]);
  return (
    <Tooltip content={children} disabled={!cut}>
      <span ref={ref} className="min-w-0 truncate">{children}</span>
    </Tooltip>
  );
}

function Tier({ tier, names, foldAt = Infinity }) {
  const [showAll, setShowAll] = useState(false);
  const { title, color, Icon, iconSize, grid, person, named, monogram } = TIERS[tier];
  const shown = showAll ? names : names.slice(0, foldAt);
  return (
    <div className="overflow-hidden rounded-xl border border-tint/[0.08] bg-surface-inset/60">
      <div className="flex items-center gap-3.5 px-4 py-3">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full" style={tinted(color)}><Icon className={iconSize} /></span>
        <h3 className="text-[0.9375rem] font-semibold text-text-primary">{title}</h3>
      </div>
      <div className={`grid border-t border-tint/[0.06] bg-surface-inset/40 px-4 py-[0.9375rem] ${grid}`}>
        {shown.map((name, index) => (
          <div key={`${index}-${name}`} className={`flex min-w-0 items-center ${person} ${named}`}>
            <span aria-hidden="true" className={`inline-flex shrink-0 items-center justify-center rounded-full font-bold ${monogram}`} style={tinted(color)}>{name.charAt(0).toUpperCase()}</span>
            <Name>{name}</Name>
          </div>
        ))}
        {names.length === 0 && (
          <div className={`flex min-w-0 items-center text-text-muted ${person}`}>
            <span aria-hidden="true" className={`shrink-0 rounded-full border-[1.5px] border-dashed bg-surface-well ${monogram}`} style={{ borderColor: `color-mix(in srgb, ${color} 45%, transparent)` }} />
            Your name
          </div>
        )}
        {shown.length < names.length && (
          <button type="button" onClick={() => setShowAll(true)} className="col-span-full inline-flex min-h-8 items-center justify-self-center rounded-control px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">Show all {names.length}</button>
        )}
      </div>
    </div>
  );
}

function Invitation({ total, credited }) {
  if (total === 0) return 'Be the first supporter and have your name here.';
  const number = 'text-sm font-bold tabular-nums text-text-primary';
  return (
    <>
      Join{' '}
      {total > credited ? (
        <Tooltip content={QUIET_SUPPORT}>
          <button type="button" className={`${number} cursor-help border-b-[1.5px] border-dotted border-tint/45 px-px focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-accent/55`}>{total}</button>
        </Tooltip>
      ) : <span className={number}>{total}</span>}
      {' '}supporter{total === 1 ? '' : 's'} and have your name here.
    </>
  );
}

export default function Supporters({ linkButtonClass }) {
  const { total, patrons, backers } = SUPPORTERS;
  return (
    <>
      <div className="flex flex-col gap-2.5 px-5 py-[1.125rem]">
        <Tier tier="patrons" names={patrons} />
        <Tier tier="backers" names={backers} foldAt={BACKERS_FOLDED_AT} />
      </div>
      <div className="flex items-center gap-4 border-t border-tint/[0.06] px-5 py-[0.8125rem]">
        <p className="min-w-0 flex-1 text-[0.8125rem] leading-relaxed text-text-muted"><Invitation total={total} credited={patrons.length + backers.length} /></p>
        <a href={KOFI_URL} target="_blank" rel="noopener noreferrer" className={`${linkButtonClass} gap-2`}><img src={kofiCup} alt="" className="block h-auto w-[1.0625rem]" />Support on Ko-fi</a>
      </div>
    </>
  );
}
