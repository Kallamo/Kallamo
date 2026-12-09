// OpenAI-style lists mix chat and embedding models, so names with "embed" come first and the rest stay.
export function orderEmbeddingModels(ids, query = '') {
  const needle = String(query || '').trim().toLowerCase();
  const matches = (ids || []).filter(id => !needle || id.toLowerCase().includes(needle));
  const isEmbedding = id => /embed/i.test(id);
  return [...matches.filter(isEmbedding), ...matches.filter(id => !isEmbedding(id))];
}
