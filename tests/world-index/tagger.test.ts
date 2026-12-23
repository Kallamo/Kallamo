import { describe, expect, test } from 'vitest';

const { runModelTagger, validateChunkTags } = require('../../src/main/features/world-index/tagger');

const categories = ['Characters', 'Locations', 'Items'].map(name => ({ name, description: name }));
const records = [
  { id: 'a', text: 'Arden drank Ember Mead by the fire.' },
  { id: 'b', text: 'Rain fell on the roof all night.' },
];
const mention = (type: string, extra = {}) => ({
  text: 'Ember Mead', canonicalName: 'Ember Mead', type, proposalKind: 'world_specific_type', evidence: 'drank Ember Mead', ...extra,
});
const reply = (type: string) => JSON.stringify({ items: [{ chunk: 0, mentions: [mention(type)] }, { chunk: 1, mentions: [] }] });

describe('Tagger replies', () => {
  test('the item kind written as the category is read as Items', () => {
    const [entry] = validateChunkTags([{ chunk: 0, mentions: [mention('world_specific_type', { proposalKind: 'named' })] }], categories, records);
    expect(entry.tags[0]).toMatchObject({ tag: 'Items', value: 'Ember Mead', proposalKind: 'world_specific_type' });
  });

  test('without an Items category it is still refused', () => {
    const rejections: { reason: string }[] = [];
    expect(validateChunkTags([{ chunk: 0, mentions: [mention('world_specific_type')] }], [categories[0]], records, rejections)).toEqual([]);
    expect(rejections[0].reason).toBe('unknown-category');
  });

  test('a refused mention fails its own passage, and the repair says why', async () => {
    const prompts: string[] = [];
    const send = async ({ newPrompt }: { newPrompt: string }) => { prompts.push(newPrompt); return reply('Beverages'); };
    const { outcomes } = await runModelTagger({ records, categories, send });
    expect(outcomes.get('a').status).toBe('failed');
    expect(outcomes.get('b').status).toBe('completed');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Why it was refused: 1 used a category this workspace does not have (for example "Beverages")');
  });
});
