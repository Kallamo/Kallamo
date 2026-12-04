import { kindOf } from './changeKinds';

// A change named by what it touched. The kind's icon in its colour says what sort of change it is.
export default function KindChip({ kind, label, className = '' }) {
  const look = kindOf(kind);
  const Icon = look.icon;
  return (
    <span data-tooltip={look.label} className={`inline-flex h-5.5 max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border-subtle bg-surface-hover/30 px-2 text-xs font-medium text-text-secondary ${className}`}>
      {Icon && <Icon aria-hidden="true" className={`h-3 w-3 shrink-0 ${look.bullet}`} />}
      <span className="truncate">{label || look.label}</span>
    </span>
  );
}

// Only the kind's icon, for rows that list several kinds at once.
export function KindIcon({ kind, className = 'h-3.5 w-3.5' }) {
  const look = kindOf(kind);
  const Icon = look.icon;
  return Icon ? <Icon aria-label={look.label} className={`shrink-0 ${look.bullet} ${className}`} /> : null;
}
