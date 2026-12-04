import { meta } from './worldbuildConfig';

// An entity named inside a record: tinted in its type's colour, never wrapping.
// `neutral` drops the entity tint for screens where colour already means something else; the dot still names the type.
export default function EntityTag({ name, type, onClick, neutral = false }: { name: string; type?: string; onClick?(): void; neutral?: boolean }) {
  const look = meta(type || '');
  const tone = neutral ? 'border-border-default bg-tint/[0.04]' : `${look.ring} bg-gradient-to-br ${look.wash} to-transparent`;
  const className = `inline-flex h-6 max-w-[16rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border ${tone} px-2.5 text-xs font-medium text-text-secondary`;
  const body = <>
    <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${look.dot}`} />
    <span className="truncate">{name}</span>
  </>;
  if (!onClick) return <span className={className}>{body}</span>;
  return <button type="button" onClick={onClick} className={`${className} transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40`}>{body}</button>;
}
