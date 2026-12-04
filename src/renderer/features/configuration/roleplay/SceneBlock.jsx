import { useState } from 'react';
import { ChevronRight, MapPin, Plus, ScrollText, Users, X } from 'lucide-react';
import SegmentedControl from '../../../components/ui/SegmentedControl';
import Button from '../../../components/ui/Button';
import SearchableSelect from '../../../components/ui/SearchableSelect';
import { meta } from '../../worldbuild/worldbuildConfig';
import { FieldLabel, Help } from '../ConfigParts';
import ResizableTextarea from '../../../components/ui/ResizableTextarea';

const entityOption = entity => ({
  id: entity.id,
  label: entity.canonicalName,
  aliases: Array.isArray(entity.aliases) ? entity.aliases : String(entity.aliases || '').split(',').map(alias => alias.trim()).filter(Boolean),
  group: meta(entity.type).label,
  dotClassName: meta(entity.type).dot
});

/** The live scene: who is played, where, who and what is present, and the situation. */
export default function SceneBlock({ sectionRef, settings, scene, groups, locationOptions, onSaveSettings, onSaveScene, onDraftSettings, onKnowEachOther }) {
  const nearbyIds = [...new Set([...(scene.possibleObserverIds || []), ...(scene.nearbyIds || [])])];
  const actorOptions = groups.actors.map(entityOption);
  const locationChoices = locationOptions.map(option => ({ ...option, icon: undefined, dotClassName: 'bg-entity-location' }));
  const byId = new Map([...groups.actors, ...groups.items].map(entity => [entity.id, entity]));
  const present = new Set([settings.playerEntityId, ...(scene.participantIds || []), ...nearbyIds].filter(Boolean));
  const cast = [...present].filter(id => groups.actors.some(actor => actor.id === id));
  const [acquainting, setAcquainting] = useState(false);

  const participants = (scene.participantIds || []).filter(id => id !== settings.playerEntityId);
  const people = [...participants.map(id => ({ id, where: 'here' })), ...nearbyIds.filter(id => !participants.includes(id)).map(id => ({ id, where: 'nearby' }))];
  const [addingPerson, setAddingPerson] = useState(false);
  const [scenarioOpen, setScenarioOpen] = useState(Boolean(settings.scenarioName || settings.scenarioSummary));
  // Moving someone between Here and Nearby is one write, so they are never in both.
  const place = (id, where) => onSaveScene({
    participantIds: where === 'here' ? [...new Set([...(scene.participantIds || []), id])] : (scene.participantIds || []).filter(item => item !== id),
    possibleObserverIds: [],
    nearbyIds: where === 'nearby' ? [...new Set([...nearbyIds, id])] : nearbyIds.filter(item => item !== id)
  });
  const removePerson = id => onSaveScene({
    participantIds: (scene.participantIds || []).filter(item => item !== id),
    possibleObserverIds: [],
    nearbyIds: nearbyIds.filter(item => item !== id)
  });

  return (
    <div ref={sectionRef} data-section="roleplay-scene" className="scroll-mt-6 border-t border-border-subtle pt-5">
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h3 className="text-sm font-semibold text-text-primary">Scene</h3>
        <Help>Used on the next turn. The Roleplay panel changes the same scene.</Help>
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <section aria-label="Where and what" className="flex flex-col gap-3.5 rounded-card border border-border-subtle bg-surface-inset p-3.5">
          <h4 className="flex items-center gap-2 text-[0.8125rem] font-semibold text-text-secondary"><MapPin aria-hidden="true" className="h-3.5 w-3.5 text-text-muted" />Where and what</h4>
          <div className="flex flex-col gap-1.5">
            <FieldLabel>Playing as</FieldLabel>
            <SearchableSelect ariaLabel="Player character" value={settings.playerEntityId || ''} onChange={value => onSaveSettings({ playerEntityId: value || null })} options={actorOptions} placeholder="Choose a character" searchInTrigger clearable={false} />
          </div>
          <div className="flex flex-col gap-1.5">
            <FieldLabel>Location</FieldLabel>
            <SearchableSelect ariaLabel="Location" value={scene.locationId || ''} onChange={value => onSaveScene({ locationId: value || null })} options={locationChoices} placeholder="Choose a location" searchInTrigger clearable={false} />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="flex items-baseline gap-2"><FieldLabel>Objects here</FieldLabel><Help>Being here doesn't change who owns them.</Help></span>
            <Chips
              ids={scene.objectIds || []}
              byId={byId}
              options={groups.items.map(entityOption).map(option => (scene.objectIds || []).includes(option.id) ? { ...option, disabled: true, disabledLabel: 'Here' } : option)}
              onAdd={id => onSaveScene({ objectIds: [...new Set([...(scene.objectIds || []), id])] })}
              onRemove={id => onSaveScene({ objectIds: (scene.objectIds || []).filter(item => item !== id) })}
              addLabel="Add an object"
              emptyText="Nothing"
            />
          </div>
        </section>

        <section aria-label="Who is here" className="flex flex-col gap-2.5 rounded-card border border-border-subtle bg-surface-inset p-3.5">
          <div className="flex items-center gap-2">
            <h4 className="flex flex-1 items-center gap-2 whitespace-nowrap text-[0.8125rem] font-semibold text-text-secondary"><Users aria-hidden="true" className="h-3.5 w-3.5 text-text-muted" />Who is here</h4>
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={cast.length < 2 || acquainting}
              data-tooltip="Marks everyone in the scene as acquainted, on each sheet. What they know stays the same."
              onClick={async () => { setAcquainting(true); try { await onKnowEachOther(cast); } finally { setAcquainting(false); } }}
            >
              They all know each other
            </Button>
          </div>
          <Help>Here is in the scene with you. Nearby is around it; the AI decides what they notice.</Help>
          {/* Four people show at once; more scroll inside, so a full scene never stretches the card beside it. */}
          <ul className="custom-scrollbar max-h-[calc(14rem+5px)] divide-y divide-border-subtle overflow-y-auto overscroll-contain rounded-control border border-border-subtle">
            {!people.length && <li className="px-3 py-2.5 text-xs text-text-subtle">No one besides you.</li>}
            {people.map(({ id, where }) => {
              const entity = byId.get(id);
              const name = entity?.canonicalName || 'Unknown';
              return (
                <li key={id} className="flex h-14 items-center gap-2.5 px-3">
                  <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${entity ? meta(entity.type).dot : 'bg-text-subtle'}`} />
                  <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-text-primary">{name}</span>
                  <SegmentedControl label={`Where is ${name}`} value={where} onChange={value => place(id, value)} className="!flex-nowrap" options={[{ value: 'here', label: 'Here' }, { value: 'nearby', label: 'Nearby' }]} />
                  <button type="button" onClick={() => removePerson(id)} aria-label={`Remove ${name}`} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-subtle hover:bg-tint/10 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
          {addingPerson ? (
            <SearchableSelect
              className="w-full sm:w-72"
              value=""
              onChange={id => { setAddingPerson(false); if (id) place(id, 'here'); }}
              onClose={() => setAddingPerson(false)}
              options={actorOptions.map(option => present.has(option.id) ? { ...option, disabled: true, disabledLabel: 'In scene' } : option)}
              placeholder="Add someone"
              searchPlaceholder="Search"
              ariaLabel="Add someone to the scene"
              searchInTrigger
              autoOpen
            />
          ) : (
            <button type="button" onClick={() => setAddingPerson(true)} className="inline-flex h-7 items-center gap-1 self-start whitespace-nowrap rounded-control border border-dashed border-border-default px-2.5 text-xs font-semibold text-text-muted hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />Add someone
            </button>
          )}
        </section>
      </div>

      <div className="mt-3 rounded-card border border-border-subtle bg-surface-inset">
        <button type="button" aria-expanded={scenarioOpen} onClick={() => setScenarioOpen(value => !value)} className="flex w-full min-w-0 items-center gap-2.5 px-3.5 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
          <ScrollText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-text-muted" />
          <span className="shrink-0 text-[0.8125rem] font-semibold text-text-secondary">Opening scenario</span>
          <span className="min-w-0 flex-1 truncate text-xs text-text-subtle">{settings.scenarioName || 'Optional. Read until the first scene ends.'}</span>
          <ChevronRight aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 text-text-disabled transition-transform ${scenarioOpen ? 'rotate-90' : ''}`} />
        </button>
        {scenarioOpen && (
          <div className="flex flex-col gap-2.5 border-t border-border-subtle p-3.5">
            <input
              aria-label="Scenario name"
              className="field-input h-10 px-3 text-sm"
              value={settings.scenarioName || ''}
              onChange={event => onDraftSettings({ scenarioName: event.target.value })}
              onBlur={() => onSaveSettings({ scenarioName: settings.scenarioName || '' })}
              placeholder="Name, e.g. Siege at dawn"
            />
            <ResizableTextarea
              aria-label="What is happening right now"
              storageKey="rules-scene-summary"
              value={settings.scenarioSummary || ''}
              onChange={event => onDraftSettings({ scenarioSummary: event.target.value })}
              onBlur={() => onSaveSettings({ scenarioSummary: settings.scenarioSummary || '' })}
              placeholder="What is happening right now"
            />
            <Help>It never changes Worldbuild canon.</Help>
          </div>
        )}
      </div>
    </div>
  );
}

function Chips({ ids, byId, options, onAdd, onRemove, addLabel, emptyText }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {!ids.length && !adding && <span className="mr-1 text-xs text-text-subtle">{emptyText}</span>}
      {ids.map(id => {
        const entity = byId.get(id);
        const name = entity?.canonicalName || 'Unknown';
        return (
          <span key={id} className="inline-flex h-7 max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border border-border-subtle bg-tint/[0.05] pl-2.5 pr-1 text-[0.8125rem] text-text-primary">
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${entity ? meta(entity.type).dot : 'bg-text-subtle'}`} />
            <span className="max-w-[12rem] truncate">{name}</span>
            <button type="button" onClick={() => onRemove(id)} aria-label={`Remove ${name}`} className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-text-subtle hover:bg-tint/10 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
              <X aria-hidden="true" className="h-3 w-3" />
            </button>
          </span>
        );
      })}
      {adding ? (
        <SearchableSelect className="w-full sm:w-64" value="" onChange={id => { setAdding(false); if (id) onAdd(id); }} onClose={() => setAdding(false)} options={options} placeholder={addLabel} searchPlaceholder="Search" ariaLabel={addLabel} searchInTrigger autoOpen />
      ) : (
        <button type="button" onClick={() => setAdding(true)} aria-label={addLabel} className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-border-default px-2.5 text-xs font-semibold text-text-muted hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />Add
        </button>
      )}
    </div>
  );
}
