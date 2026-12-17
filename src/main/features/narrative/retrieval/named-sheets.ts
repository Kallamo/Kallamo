import type Database from 'better-sqlite3';
import { loadEntities } from './assembler';
import { createWorldbuildView, renderCard, renderSheet } from './entity-tiers';
import { NameIndex } from './needs';

export interface NamedSheet {
  entityId: string;
  name: string;
  tier: 'sheet' | 'card';
  text: string;
}

const MAX_SHEETS = 8;
const MAX_CARDS = 8;

/**
 * The Worldbuild entries a piece of prose names: a full sheet for what the passage being worked on
 * names, a card for what only the text around it names.
 */
export function namedSheets(db: Database.Database, workspaceId: string, { focus, around = '' }: { focus: string; around?: string }): NamedSheet[] {
  const entities = loadEntities(db, workspaceId);
  if (!entities.length) return [];
  const names = new NameIndex(entities);
  const view = createWorldbuildView(db, workspaceId);
  const inFocus = names.mentionsLoose(focus).slice(0, MAX_SHEETS);
  const focusIds = new Set(inFocus.map(match => match.entityId));
  const nearby = names.mentionsLoose(around).filter(match => !focusIds.has(match.entityId)).slice(0, MAX_CARDS);
  const render = (entityId: string, tier: NamedSheet['tier']): NamedSheet[] => {
    const entity = view.entity(entityId);
    return entity ? [{ entityId, name: entity.canonicalName, tier, text: tier === 'sheet' ? renderSheet(view, entity) : renderCard(view, entity) }] : [];
  };
  return [...inFocus.flatMap(match => render(match.entityId, 'sheet')), ...nearby.flatMap(match => render(match.entityId, 'card'))];
}
