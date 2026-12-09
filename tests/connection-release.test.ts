import { describe, expect, it } from 'vitest';

const { releaseAdvancedConnections } = require('../src/main/features/llm/connection-release');

describe('releaseAdvancedConnections', () => {
  const known = new Set(['api_kept']);

  it('sends embeddings back to the local model when their connection is gone', () => {
    const result = releaseAdvancedConnections({ embeddingEngine: 'external', embeddingApiProfileId: 'api_gone', embeddingModelName: 'nomic-embed' }, known);
    expect(result).toMatchObject({ changed: true, embeddingReleased: true });
    expect(result.advanced).toMatchObject({ embeddingEngine: 'local', embeddingApiProfileId: '', embeddingModelName: '' });
  });

  it('clears a leftover id without re-indexing when embeddings already run locally', () => {
    const result = releaseAdvancedConnections({ embeddingEngine: 'local', embeddingApiProfileId: 'api_gone' }, known);
    expect(result).toMatchObject({ changed: true, embeddingReleased: false });
    expect(result.advanced.embeddingApiProfileId).toBe('');
  });

  it('releases every role, the story pass included, and keeps live connections', () => {
    const result = releaseAdvancedConnections({
      narrativeStoryApiProfileId: 'api_gone', narrativeStoryModelName: 'm',
      taggerApiProfileId: 'api_kept', taggerModelName: 't',
      embeddingEngine: 'external', embeddingApiProfileId: 'api_kept'
    }, known);
    expect(result.advanced).toMatchObject({
      narrativeStoryApiProfileId: '', narrativeStoryModelName: '',
      taggerApiProfileId: 'api_kept', taggerModelName: 't',
      embeddingEngine: 'external', embeddingApiProfileId: 'api_kept'
    });
    expect(result.embeddingReleased).toBe(false);
  });

  it('reports no change when nothing points at a missing connection', () => {
    expect(releaseAdvancedConnections({ systemApiProfileId: 'api_kept' }, known).changed).toBe(false);
  });
});
