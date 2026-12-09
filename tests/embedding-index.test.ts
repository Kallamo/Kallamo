import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openTestDatabase } from './sqlite-test-database';

const { readEmbeddingIndexState, writeIndexStamp, decideIndexState } = require('../src/main/features/knowledge/embedding-index');

const LOCAL = { model: 'Xenova/multilingual-e5-small', dimension: 3 };
const localStamp = { engine: 'local', model: LOCAL.model, dimension: LOCAL.dimension };
const connection = { embeddingEngine: 'external', embeddingApiProfileId: 'api_one', embeddingModelName: 'text-embedding-3-small' };

describe('embedding index state', () => {
  let db: any;
  const setAdvanced = (advanced: object) => db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('advanced', ?)").run(JSON.stringify(advanced));
  const setStamp = (stamp: object) => db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('rag_model_metadata', ?)").run(JSON.stringify(stamp));
  const addChunk = (id: string, size: number) => db.prepare("INSERT INTO knowledge_chunks (id, ownerId, ownerType, source, text, vector, createdAt) VALUES (?, 'o', 'chat_kb', 's', 't', ?, 1)")
    .run(id, JSON.stringify(Array.from({ length: size }, () => 0.1)));
  const stampValue = () => JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'rag_model_metadata'").get().value);

  beforeEach(() => {
    db = openTestDatabase(':memory:');
    db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE knowledge_chunks (id TEXT PRIMARY KEY, ownerId TEXT, ownerType TEXT, source TEXT, text TEXT, vector TEXT, createdAt INTEGER)`);
  });
  afterEach(() => db.close());

  it('is current when the stamp matches the settings', () => {
    setAdvanced({ embeddingEngine: 'local' });
    setStamp(localStamp);
    addChunk('a', 3);
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('current');
  });

  it('goes out of date when the engine, connection or model changes', () => {
    addChunk('a', 3);
    writeIndexStamp(db, { engine: 'external', apiProfileId: 'api_one', model: 'text-embedding-3-small' });
    setAdvanced(connection);
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('current');
    setAdvanced({ ...connection, embeddingModelName: 'text-embedding-3-large' });
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('stale');
    setAdvanced({ ...connection, embeddingApiProfileId: 'api_two' });
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('stale');
    setAdvanced({ embeddingEngine: 'local' });
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('stale');
  });

  it('reads unsaved settings without writing a stamp', () => {
    setAdvanced({ embeddingEngine: 'local' });
    setStamp(localStamp);
    addChunk('a', 3);
    expect(readEmbeddingIndexState(db, LOCAL, connection).state).toBe('stale');
    expect(stampValue()).toEqual(localStamp);
  });

  it('stamps an empty index with the current settings', () => {
    setAdvanced(connection);
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('current');
    expect(stampValue()).toMatchObject({ engine: 'external', apiProfileId: 'api_one', model: 'text-embedding-3-small' });
  });

  it('settles stamps from before 2.0.1 by the size of the stored vectors', () => {
    setStamp({ model: LOCAL.model, dimension: LOCAL.dimension });
    setAdvanced(connection);
    addChunk('a', 5);
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('current');
    expect(stampValue()).toMatchObject({ engine: 'external', model: 'text-embedding-3-small' });

    setStamp({ model: LOCAL.model, dimension: LOCAL.dimension });
    addChunk('b', 3);
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('stale');

    setAdvanced({ embeddingEngine: 'local' });
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('stale');
    db.prepare("DELETE FROM knowledge_chunks WHERE id = 'a'").run();
    expect(readEmbeddingIndexState(db, LOCAL).state).toBe('current');
    expect(stampValue()).toEqual(localStamp);
  });

  it('treats a missing stamp on the local model as out of date', () => {
    expect(decideIndexState({ stamp: null, identity: localStamp, chunkCount: 4, localSizedCount: 4 })).toBe('stale');
  });
});

describe('decideIndexState', () => {
  it('ignores empty vectors when reading an old local stamp', () => {
    const legacy = { engine: 'local', model: 'Xenova/multilingual-e5-small', legacy: true };
    const identity = { engine: 'local', model: 'Xenova/multilingual-e5-small', dimension: 3 };
    expect(decideIndexState({ stamp: legacy, identity, chunkCount: 5, localSizedCount: 4, vectorCount: 4 })).toBe('current');
    expect(decideIndexState({ stamp: legacy, identity, chunkCount: 5, localSizedCount: 3, vectorCount: 4 })).toBe('stale');
  });
});
