import React, { useState } from 'react';
import { ChevronRight, ExternalLink, GitPullRequest } from 'lucide-react';
import Modal from '../../components/ui/Modal';
import { GithubIcon } from '../../components/ui/BrandIcons';

const REPO = 'https://github.com/Kallamo/Kallamo';

// Shipped with the app so About works offline; add a pull request here when it is merged.
// Pull requests are listed newest first; merged is the year and month.
export const CONTRIBUTORS = [
  {
    name: 'Allen Smith',
    handle: 'lotaris-xx',
    pulls: [
      { number: 10, title: 'Fixed entity updates failing on newly imported characters', merged: '2026-12' },
    ],
  },
];

// The mark's order, so each contributor is one more pen in the spectrum.
const MONOGRAM_COLORS = ['#9c27b0', '#3b82f6', '#10b981', '#FBCB2D', '#ff5f56'];
const FOLDED_AT = 4;

export const pullUrl = number => `${REPO}/pull/${number}`;
const profileUrl = handle => `https://github.com/${handle}`;

function mergedLabel(merged) {
  const [year, month] = merged.split('-').map(Number);
  return new Date(year, month - 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export function Monogram({ text, index, className = 'h-10 w-10 text-[0.9375rem]' }) {
  const color = MONOGRAM_COLORS[index % MONOGRAM_COLORS.length];
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-bold ${className}`}
      style={{
        background: `color-mix(in srgb, ${color} 16%, transparent)`,
        color: `color-mix(in srgb, ${color} 55%, #fff)`,
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 35%, transparent)`,
      }}
    >
      {text.charAt(0).toUpperCase()}
    </span>
  );
}

function Identity({ contributor, index }) {
  const title = contributor.name || contributor.handle;
  return (
    <>
      <Monogram text={title} index={index} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[0.9375rem] font-semibold text-text-primary">{title}</div>
        {contributor.name && (
          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[0.8125rem] text-text-secondary">
            <GithubIcon className="h-3.5 w-3.5 shrink-0 text-text-muted" />
            <span className="sr-only">GitHub </span>
            <span className="truncate">{contributor.handle}</span>
          </div>
        )}
      </div>
    </>
  );
}

function ContributorCard({ contributor, index, linkButtonClass, onShowPulls }) {
  const [latest] = contributor.pulls;
  const count = contributor.pulls.length;
  const countLabel = `${count} pull request${count === 1 ? '' : 's'}`;
  return (
    <div className="overflow-hidden rounded-xl border border-tint/[0.08] bg-surface-inset/60">
      <div className="flex items-center gap-3.5 px-4 py-3.5">
        <Identity contributor={contributor} index={index} />
        <a href={profileUrl(contributor.handle)} target="_blank" rel="noopener noreferrer" className={`${linkButtonClass} gap-2`}><GithubIcon className="h-3.5 w-3.5" />GitHub profile</a>
      </div>
      <div className="flex items-center gap-3 border-t border-tint/[0.06] bg-surface-inset/40 px-4 py-2.5">
        {count > 1 ? (
          <button type="button" onClick={onShowPulls} className="-my-1 -ml-1.5 inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-semibold text-text-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
            <GitPullRequest className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />{countLabel}<ChevronRight className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
          </button>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-text-secondary">
            <GitPullRequest className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />{countLabel}
          </span>
        )}
        <span className="h-3.5 w-px shrink-0 bg-tint/10" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-text-secondary">
          {count > 1 && <span className="mr-1.5 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-text-muted">Latest</span>}
          {latest.title}
        </span>
        <a href={pullUrl(latest.number)} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border-default bg-surface-panel/70 px-2 py-0.5 text-xs font-semibold tabular-nums text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">#{latest.number}<ExternalLink className="h-3 w-3" aria-hidden="true" /></a>
      </div>
    </div>
  );
}

function PullsDialog({ contributor, index, linkButtonClass, onClose }) {
  return (
    <Modal onClose={onClose} size="lg" title={contributor.name || contributor.handle} subtitle={contributor.name ? contributor.handle : null} leading={<Monogram text={contributor.name || contributor.handle} index={index} />}>
      <div className="flex items-center justify-between px-5 pb-2 pt-4 text-xs font-semibold text-text-muted">
        <span>{contributor.pulls.length} merged pull requests</span>
        <span>Newest first</span>
      </div>
      <div className="flex max-h-[18.75rem] flex-col divide-y divide-tint/[0.05] overflow-y-auto px-3 pb-2">
        {contributor.pulls.map(pull => (
          <a key={pull.number} href={pullUrl(pull.number)} target="_blank" rel="noopener noreferrer" className="group flex items-center gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
            <span className="w-10 shrink-0 text-xs font-semibold tabular-nums text-text-muted">#{pull.number}</span>
            <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-text-primary">{pull.title}</span>
            <span className="shrink-0 text-xs text-text-subtle">{mergedLabel(pull.merged)}</span>
            <ExternalLink className="h-3.5 w-3.5 shrink-0 text-text-subtle transition-colors group-hover:text-text-primary" aria-hidden="true" />
          </a>
        ))}
      </div>
      <div className="flex items-center gap-3 border-t border-border-subtle bg-surface-inset/40 px-5 py-3.5">
        <span className="caption flex-1">Each one opens on GitHub.</span>
        <a href={profileUrl(contributor.handle)} target="_blank" rel="noopener noreferrer" className={`${linkButtonClass} gap-2`}><GithubIcon className="h-3.5 w-3.5" />GitHub profile</a>
      </div>
    </Modal>
  );
}

export default function Contributors({ linkButtonClass }) {
  const [showAll, setShowAll] = useState(false);
  const [openIndex, setOpenIndex] = useState(null);
  const shown = showAll ? CONTRIBUTORS : CONTRIBUTORS.slice(0, FOLDED_AT);
  return (
    <>
      <div className="flex flex-col gap-2.5">
        {shown.map((contributor, index) => (
          <ContributorCard key={contributor.handle} contributor={contributor} index={index} linkButtonClass={linkButtonClass} onShowPulls={() => setOpenIndex(index)} />
        ))}
      </div>
      {CONTRIBUTORS.length > FOLDED_AT && !showAll && (
        <div className="flex justify-center">
          <button type="button" onClick={() => setShowAll(true)} className="inline-flex min-h-8 items-center rounded-control px-3 text-xs font-semibold text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">Show all {CONTRIBUTORS.length}</button>
        </div>
      )}
      {openIndex !== null && (
        <PullsDialog contributor={CONTRIBUTORS[openIndex]} index={openIndex} linkButtonClass={linkButtonClass} onClose={() => setOpenIndex(null)} />
      )}
    </>
  );
}
