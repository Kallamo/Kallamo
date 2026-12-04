import React from 'react';

// Below this width of the space it sits in, an option with an icon shows only its icon and count,
// so a bar of filters never runs past its box. Static classes, so Tailwind can see them.
const COLLAPSE_BELOW = {
  sm: '@max-[22rem]:sr-only',
  md: '@max-[30rem]:sr-only',
  lg: '@max-[42rem]:sr-only'
};

// `bare` drops the frame so the control can sit inside a bar that already has one.
// `collapse` (sm, md or lg) wraps the control in a container that measures the space it has.
export default function SegmentedControl({ value, onChange, options, label, className = '', disabled = false, bare = false, collapse = null }) {
  const hideLabel = collapse ? COLLAPSE_BELOW[collapse] || COLLAPSE_BELOW.md : '';
  const control = (
    <div role="radiogroup" aria-label={label} className={`inline-flex max-w-full gap-1 p-1 ${bare ? 'shrink-0 flex-nowrap' : 'flex-wrap rounded-control border border-border-default bg-surface-input'} ${collapse ? '!flex-nowrap' : ''} ${className}`}>
      {options.map((option) => {
        const selected = option.value === value;
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled || option.disabled}
            data-tooltip={collapse && Icon && option.label ? [option.label, option.tooltip].filter(Boolean).join('. ') : option.tooltip}
            onClick={() => onChange(option.value)}
            className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors
              focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50
              ${selected ? 'bg-accent/[0.13] text-accent shadow-sm ring-1 ring-inset ring-accent/45' : 'text-text-muted hover:bg-surface-hover/55 hover:text-text-primary'}`}
          >
            {Icon ? <Icon className={`h-3.5 w-3.5 ${option.iconClassName || ''}`} aria-hidden="true" /> : null}
            {option.label && <span className={Icon ? hideLabel : ''}>{option.label}</span>}
            {option.count != null && <span className={`font-medium tabular-nums ${option.count === 0 ? 'text-text-disabled' : 'text-text-subtle'}`}>{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
  return collapse ? <div className="@container w-full min-w-0">{control}</div> : control;
}
