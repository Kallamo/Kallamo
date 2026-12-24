import { useState } from 'react';
import { Check, Sparkles, SquarePlus, X } from 'lucide-react';
import Modal from '../../../components/ui/Modal';
import Button from '../../../components/ui/Button';
import SegmentedControl from '../../../components/ui/SegmentedControl';
import { meta } from '../../worldbuild/worldbuildConfig';
import { DEFAULT_ENTITY_CREATION_POLICY, normalizeEntityCreationPolicy } from '../../../../shared/entity-creation-policy';

const MODES = [
  { value: 'off', label: 'Off', icon: X, hint: 'stays in the turn only' },
  { value: 'review', label: 'Review', icon: Sparkles, hint: 'in the story now, waits for Worldbuild' },
  { value: 'auto', label: 'Automatic', icon: Check, hint: 'joins Worldbuild' }
];

export const CREATION_GROUPS = [
  { label: 'People', type: 'Characters', rows: [
    { kind: 'characters', label: 'Characters', description: 'Someone who appears with a name, a title or a role that stays.' },
    { kind: 'races', type: 'Races', label: 'Races', description: 'A new people. Turn it on if your world grows its peoples in play.' }
  ] },
  { label: 'Creatures', type: 'Creatures', rows: [
    { kind: 'creatures', label: 'Specific creatures', description: 'One being you could point at, of a species the world already has.' },
    { kind: 'species', label: 'Species groups', description: 'A kind of creature, like a pack or a breed, never one of them.' }
  ] },
  { label: 'Items', type: 'Items', rows: [
    { kind: 'named', label: 'Named items', description: 'A unique thing with a name, a mark or an owner of its own.' },
    { kind: 'ordinary', label: 'Ordinary items', description: 'Common things like rope or a lantern. Inventory already keeps them.' }
  ] },
  { label: 'Locations', type: 'Locations', rows: [
    { kind: 'spots', label: 'Spots', description: 'A room or corner inside a place.' },
    { kind: 'places', label: 'Places', description: 'Somewhere a scene happens.' },
    { kind: 'areas', label: 'Areas', description: 'A district or stretch that holds many places.' },
    { kind: 'regions', label: 'Regions', description: 'Land wider than any scene.' }
  ] },
  { label: 'Factions', type: 'Factions', rows: [
    { kind: 'factions', label: 'Factions', description: 'A guild, an order, a gang or a house with a name of its own.' }
  ] }
];

/** Off, Review or Automatic for each kind of thing a scene can bring into the world. */
export default function EntityCreationDialog({ value, updatePolicy, autoApplyAll = false, onSave, onClose }) {
  const [policy, setPolicy] = useState(() => normalizeEntityCreationPolicy(value));
  const change = (kind, mode) => {
    const next = { ...policy, [kind]: mode };
    setPolicy(next);
    onSave(next);
  };
  const reset = () => {
    const next = { ...DEFAULT_ENTITY_CREATION_POLICY };
    setPolicy(next);
    onSave(next);
  };

  return (
    <Modal
      title="What the AI may create"
      icon={SquarePlus}
      iconClassName="text-text-muted"
      subtitle="When something new shows up in a scene"
      onClose={onClose}
      size="xl"
      className="max-h-[calc(100vh-2rem)]"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 py-4 sm:px-6">
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {MODES.map(mode => {
            const Icon = mode.icon;
            return <span key={mode.value} className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border border-border-subtle bg-surface-hover/25 px-2 text-xs text-text-secondary"><Icon aria-hidden="true" className="h-3 w-3 text-text-muted" /><span className="font-semibold">{mode.label}:</span>{mode.hint}</span>;
          })}
        </div>
        {/* The list scrolls inside its own box, so the legend, the note and the footer stay in view and no row is cut. */}
        <div className="custom-scrollbar min-h-0 flex-1 divide-y divide-border-subtle overflow-y-auto overscroll-contain rounded-card border border-border-subtle bg-surface-inset">
          {CREATION_GROUPS.flatMap(group => group.rows.map(row => {
            // Every row carries its type's medallion; a row of its own type (races) shows that one.
            const look = meta(row.type || group.type);
            const Icon = look.icon;
            return (
              <div key={row.kind} className="flex items-center gap-3 px-3 py-2">
                <span aria-hidden="true" className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-control border ${look.medallion}`}><Icon className="h-3.5 w-3.5" /></span>
                <div className="min-w-0 flex-1">
                  <span className="block truncate text-[0.8125rem] font-semibold text-text-primary">{row.label}</span>
                  <span className="block truncate text-xs text-text-subtle" data-tooltip={row.description}>{row.description}</span>
                </div>
                <SegmentedControl label={row.label} value={policy[row.kind]} options={MODES.map(({ value, label }) => ({ value, label }))} onChange={mode => change(row.kind, mode)} className="!flex-nowrap shrink-0" />
              </div>
            );
          }))}
        </div>
        <p className="shrink-0 text-xs leading-relaxed text-text-subtle">
          Spots and places are only made inside one that exists.
          {updatePolicy === 'review' && ' While changes are set to Review everything, Automatic ones wait for you too.'}
          {updatePolicy === 'apply-everything' && ' Apply Everything treats Review and Automatic creation modes alike. Off remains Off.'}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-border-subtle px-6 py-3.5">
        <span className="flex-1" />
        <Button variant="ghost" onClick={reset}>Reset to defaults</Button>
        <Button variant="primary" onClick={onClose} autoFocus>Done</Button>
      </div>
    </Modal>
  );
}
