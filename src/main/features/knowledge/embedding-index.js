// Vectors from different embedding models cannot be compared, so the index records which engine,
// connection and model made it, and search is out of date whenever that differs from the settings.
const STAMP_KEY = 'rag_model_metadata';

function embeddingIdentity(advanced, local) {
  if ((advanced?.embeddingEngine || 'local') !== 'external') {
    return { engine: 'local', model: local.model, dimension: local.dimension };
  }
  return {
    engine: 'external',
    apiProfileId: advanced.embeddingApiProfileId || '',
    model: String(advanced.embeddingModelName || '').trim()
  };
}

function sameIdentity(a, b) {
  if (!a || !b || a.engine !== b.engine || a.model !== b.model) return false;
  return a.engine === 'local' || a.apiProfileId === b.apiProfileId;
}

// Stamps written before 2.0.1 hold only the local model; they never say which engine made the vectors.
function parseIndexStamp(raw) {
  try {
    const stamp = JSON.parse(raw);
    if (!stamp || typeof stamp !== 'object') return null;
    return { ...stamp, engine: stamp.engine || 'local', legacy: !stamp.engine };
  } catch {
    return null;
  }
}

// 'adopt' means the stored vectors already fit the settings and only the stamp is missing.
// Without a full stamp, vector sizes are the only hint: the local model's size against any other.
function decideIndexState({ stamp, identity, chunkCount, localSizedCount, vectorCount = chunkCount }) {
  if (!chunkCount) return 'adopt';
  if (stamp && !stamp.legacy) return sameIdentity(stamp, identity) ? 'current' : 'stale';
  if (identity.engine === 'local') {
    if (!stamp || !sameIdentity(stamp, identity)) return 'stale';
    return localSizedCount === vectorCount ? 'current' : 'stale';
  }
  return localSizedCount ? 'stale' : 'adopt';
}

function readEmbeddingIndexState(db, local, advancedOverride = null) {
  let advanced = advancedOverride;
  if (!advanced) {
    try { advanced = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'advanced'").get()?.value || '{}'); } catch { advanced = {}; }
  }
  const identity = embeddingIdentity(advanced, local);
  const stamp = parseIndexStamp(db.prepare('SELECT value FROM settings WHERE key = ?').get(STAMP_KEY)?.value);
  const chunkCount = db.prepare('SELECT COUNT(*) AS c FROM knowledge_chunks').get().c;
  const needsSizes = chunkCount && (!stamp || stamp.legacy);
  // Empty vectors say nothing about the model that made the rest.
  const sizes = needsSizes
    ? db.prepare(`SELECT COALESCE(SUM(json_array_length(vector) = ?), 0) AS localSized, COALESCE(SUM(json_array_length(vector) > 0), 0) AS sized
      FROM knowledge_chunks WHERE json_valid(vector)`).get(local.dimension)
    : { localSized: 0, sized: 0 };
  let state = decideIndexState({ stamp, identity, chunkCount, localSizedCount: sizes.localSized, vectorCount: sizes.sized });
  // Settled once: a full stamp keeps later checks from scanning every vector.
  if (!advancedOverride && (state === 'adopt' || (state === 'current' && stamp?.legacy))) {
    writeIndexStamp(db, identity);
    state = 'current';
  }
  return { state: state === 'adopt' ? 'current' : state, identity, stamp, chunkCount };
}

function writeIndexStamp(db, identity) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(STAMP_KEY, JSON.stringify(identity));
}

module.exports = { STAMP_KEY, embeddingIdentity, sameIdentity, parseIndexStamp, decideIndexState, readEmbeddingIndexState, writeIndexStamp };
