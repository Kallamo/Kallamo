import { describe, expect, it } from 'vitest';
import { orderEmbeddingModels } from '../src/renderer/features/configuration/embedding-models';

describe('orderEmbeddingModels', () => {
  const ids = ['gpt-4o', 'text-embedding-3-small', 'nomic-embed-text', 'gpt-4o-mini', 'text-embedding-3-large'];

  it('lists embedding models first and keeps the others', () => {
    expect(orderEmbeddingModels(ids)).toEqual(['text-embedding-3-small', 'nomic-embed-text', 'text-embedding-3-large', 'gpt-4o', 'gpt-4o-mini']);
  });

  it('narrows by the typed text', () => {
    expect(orderEmbeddingModels(ids, ' Small ')).toEqual(['text-embedding-3-small']);
    expect(orderEmbeddingModels(ids, 'mini')).toEqual(['gpt-4o-mini']);
    expect(orderEmbeddingModels(null)).toEqual([]);
  });
});
