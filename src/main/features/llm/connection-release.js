const CONNECTION_ROLES = ['system', 'tagger', 'summarizer', 'narrativeState', 'narrativeStory', 'retrievalPlanner'];

// Clears every advanced setting that names a connection no longer in knownIds. Embeddings fall
// back to the local model instead of keeping a dangling id that makes every search fail quietly.
function releaseAdvancedConnections(advanced, knownIds) {
  const next = { ...advanced };
  let changed = false;
  for (const role of CONNECTION_ROLES) {
    const id = next[`${role}ApiProfileId`];
    if (!id || knownIds.has(id)) continue;
    next[`${role}ApiProfileId`] = '';
    next[`${role}ModelName`] = '';
    changed = true;
  }
  let embeddingReleased = false;
  if (next.embeddingApiProfileId && !knownIds.has(next.embeddingApiProfileId)) {
    next.embeddingApiProfileId = '';
    next.embeddingModelName = '';
    if (next.embeddingEngine === 'external') {
      next.embeddingEngine = 'local';
      embeddingReleased = true;
    }
    changed = true;
  }
  return { advanced: next, changed, embeddingReleased };
}

module.exports = { CONNECTION_ROLES, releaseAdvancedConnections };
