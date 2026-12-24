const { ipcMain, shell, dialog, BrowserWindow, clipboard, nativeImage } = require('electron');
const log = require('electron-log');

// navigator.clipboard is focus/permission-gated in Electron; the native clipboard is not.
ipcMain.handle('copy-to-clipboard', (event, text) => {
  clipboard.writeText(String(text == null ? '' : text));
  return true;
});
const path = require('path');
const fs = require('fs');
const AdmZip = require('adm-zip');
const os = require('os');
const https = require('https');
const crypto = require('crypto');
const db = require('./database');
const { getMessagePage, getMessageDebugNotice, debugNoticeToSave } = require('./features/chat/message-pages');
const { findPendingNarrativeTurn } = require('./features/chat/narrative-turns');
const { ROLE_IDS, resolveAiEngineRole } = require('./features/ai-engine/role-resolver');
const {
  syncSummarizedIndex,
  deleteSummaryBlock,
  rebuildSummaryBlock,
  resetSummaries,
  setMessagesExcluded,
  archiveTokenTotals,
  moveMessagesToThread,
  planThreadMove
} = require('./features/chat/archive-store');
const { expandStoryMove } = require('./features/chat/thread-move');
const { normalizeThread, threadSummaryBlocks, readThreadState, writeThreadState, messageThread, clampShare, DESK_SOURCES } = require('./features/chat/threads');
const { parseMemoryBlocks } = require('./features/chat/archive-coverage');
const { selectActiveMessages, selectArchivableMessages, coverageStats } = require('./features/chat/archive-coverage');
const { registerWorkspaceStateIpc } = require('./features/workspace-state/workspace-state');
const { createWorldbuildDataService } = require('./features/worldbuild/worldbuild-data');
const { exportAuthoredKnowledge, importAuthoredKnowledge, exportAuthoredFacts, importAuthoredFacts } = require('./features/worldbuild/knowledge-package');
const entitiesStore = require('./entities');
const inWorldTexts = require('./features/worldbuild/in-world-texts');
const worldChanges = require('./features/worldbuild/world-changes');
const packageParts = require('./features/worldbuild/package-parts');
const packageIdentity = require('./features/worldbuild/package-identity');
const { chunkText, extractTextFromFile, extractDocxHtml, vectorizeChunks, insertChunksToDb, deleteChunksFromDb, searchKnowledgeBase, searchChatKnowledgeBase, searchChatMemories, RAG_MODEL_ID, RAG_MODEL_DIM, generateEmbeddingVector, countTokens } = require('./rag-service');
const { normalizeMaxApiPayload } = require('./features/llm/payload-budget');
const { detectedContextWindows, refreshContextWindow, refreshLocalContextWindows } = require('./features/llm/local-context-window');
const { listProviderModels } = require('./features/llm/provider-models');

registerWorkspaceStateIpc(ipcMain);
const worldbuildData = createWorldbuildDataService(db);
entitiesStore.onRelationshipChanged(change => worldbuildData.recordRelationship(change));

const appDataPath = process.env.APPDATA || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.local', 'share'));
const dataDir = path.join(appDataPath, 'Kallamo');
const profilesDir = path.join(dataDir, 'AI Profiles');
const chatsDir = path.join(dataDir, 'ChatHistory');
const worldIndexJobs = new Map();
const { createEntityImages } = require('./features/worldbuild/entity-images');
const { purgeWorkspace } = require('./features/workspace/workspace-ownership');
const { pendingIds: pendingWorkspaceIds, purgeUnfinished: purgeUnfinishedWorkspaces } = require('./features/workspace/pending-workspaces');
const { purgeDeadTurns } = require('./features/narrative/turn-ownership');
const { purgeDocuments, purgeFolder } = require('./features/workspace/document-ownership');
const { applyKnowledgeFileChanges, carryIndexState, parseFiles, ragIndexSignature } = require('./features/chat/knowledge-files');
const entityImages = createEntityImages({ db, dataDir, nativeImage });
// Rows written before paths became relative, and files nothing points at any more.
try {
  for (const row of db.prepare('SELECT workspace_id, location_id, image_path FROM roleplay_location_backgrounds').all()) {
    const stored = entityImages.toStored(row.image_path);
    if (stored !== row.image_path) db.prepare('UPDATE roleplay_location_backgrounds SET image_path = ? WHERE workspace_id = ? AND location_id = ?').run(stored, row.workspace_id, row.location_id);
  }
  entityImages.sweep();
} catch (error) { console.warn('[entity-images] startup check failed:', error.message); }
// The renderer gets absolute paths it can serve; the database keeps relative ones.
const withBackground = (workspaceId, background) => background && {
  ...background,
  imagePath: entityImages.resolve(background.imagePath),
  focus: entityImages.backgroundFocus(workspaceId, background.sourceLocationId),
};

function hashText(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex');
}

function worldIndexScope(tier) {
  if (tier === 'searchable') return { ownerType: 'chat_kb', sourceClause: '', params: [] };
  if (tier === 'custom') return { ownerType: 'chat_memory', sourceClause: "AND (kc.id LIKE 'manual_%' OR kc.id LIKE 'mem_%')", params: [] };
  return { ownerType: 'chat_memory', sourceClause: "AND kc.source = 'Chat Archive'", params: [] };
}

function getWorldIndexStatus(chatId, tier) {
  const scope = worldIndexScope(tier);
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN wis.status = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN wis.status = 'completed' AND EXISTS (SELECT 1 FROM chunk_tags ct WHERE ct.chunkId = kc.id) THEN 1 ELSE 0 END) AS tagged,
      SUM(CASE WHEN wis.status = 'completed' AND NOT EXISTS (SELECT 1 FROM chunk_tags ct WHERE ct.chunkId = kc.id) THEN 1 ELSE 0 END) AS empty,
      SUM(CASE WHEN wis.status = 'failed' THEN 1 ELSE 0 END) AS failed
    FROM knowledge_chunks kc
    LEFT JOIN world_index_chunk_status wis ON wis.chunkId = kc.id
    WHERE kc.ownerId = ? AND kc.ownerType = ? ${scope.sourceClause}
  `).get(chatId, scope.ownerType);
  const latest = db.prepare('SELECT * FROM world_index_runs WHERE chatId = ? AND tier = ? ORDER BY startedAt DESC LIMIT 1').get(chatId, tier);
  const key = `${chatId}:${tier}`;
  const active = worldIndexJobs.get(key);
  const total = row.total || 0;
  return {
    total,
    completed: row.completed || 0,
    tagged: row.tagged || 0,
    empty: row.empty || 0,
    failed: row.failed || 0,
    pending: Math.max(0, total - (row.completed || 0)),
    latest: latest || null,
    active: active ? active.state : null,
  };
}

function getWorldIndexErrors(chatId) {
  const runs = db.prepare(`
    SELECT id, tier, mode, status, failedChunks, error, startedAt, completedAt
    FROM world_index_runs
    WHERE chatId = ? AND status IN ('partial', 'failed') AND dismissedAt IS NULL
    ORDER BY completedAt DESC, startedAt DESC
  `).all(chatId);
  const failedSources = db.prepare(`
    SELECT kc.source AS source, COUNT(*) AS chunks, COALESCE(wis.error, '') AS error
    FROM world_index_chunk_status wis
    JOIN knowledge_chunks kc ON kc.id = wis.chunkId
    WHERE wis.lastRunId = ? AND wis.status = 'failed'
    GROUP BY kc.source, wis.error
    ORDER BY chunks DESC, source COLLATE NOCASE
  `);
  return runs.map(run => ({ ...run, sources: failedSources.all(run.id) }));
}

async function indexProfileKnowledgeBase(sender, profileId, knowledgeFilesInput) {
  const knowledgeFiles = typeof knowledgeFilesInput === 'string'
    ? JSON.parse(knowledgeFilesInput)
    : (knowledgeFilesInput || []);

  const kbDir = path.join(profilesDir, profileId, 'KnowledgeBase');
  if (!fs.existsSync(kbDir)) {
    fs.mkdirSync(kbDir, { recursive: true });
  }

  let chunkSize = 500;
  try {
    const rowAdvanced = db.prepare("SELECT value FROM settings WHERE key = 'advanced'").get();
    if (rowAdvanced) {
      const advanced = JSON.parse(rowAdvanced.value);
      chunkSize = parseInt(advanced.chunkSize, 10) || 500;
    }
  } catch (e) { }

  let modified = false;

  const ragFiles = knowledgeFiles.filter(file => file.strategy === 'rag_search');

  const activeRagSources = new Set(ragFiles.map(f => f.name));
  const existingChunksSources = db.prepare('SELECT DISTINCT source FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?').all(profileId, 'profile_kb').map(r => r.source);

  for (const src of existingChunksSources) {
    const allKnownFiles = new Set(knowledgeFiles.map(f => f.name));
    if (allKnownFiles.has(src) && !activeRagSources.has(src)) {
      console.log(`[RAG Indexer] Garbage collecting chunks for profile file: ${src}`);
      deleteChunksFromDb(profileId, 'profile_kb', src);
      modified = true;
    }
  }

  for (const src of existingChunksSources) {
    const allKnownFiles = new Set(knowledgeFiles.map(f => f.name));
    if (!allKnownFiles.has(src)) {
      // Don't GC manual snippets, they are not represented in knowledgeFiles
      const onlyManual = db.prepare(
        "SELECT COUNT(*) AS cnt FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ? AND source = ? AND id NOT LIKE 'manual_%' AND id NOT LIKE 'mem_%'"
      ).get(profileId, 'profile_kb', src);
      if (onlyManual.cnt === 0) continue;

      console.log(`[RAG Indexer] Garbage collecting deleted profile file chunks: ${src}`);
      deleteChunksFromDb(profileId, 'profile_kb', src);
      modified = true;
    }
  }

  for (const file of ragFiles) {
    if (!file.internalPath || !fs.existsSync(file.internalPath)) {
      console.warn(`[RAG Indexer] File not found: ${file.internalPath}`);
      continue;
    }

    let currentMtime = 0;
    try {
      currentMtime = fs.statSync(file.internalPath).mtimeMs;
    } catch (err) {
      console.warn(`[RAG Indexer] Failed to stat file: ${file.internalPath}`, err);
      continue;
    }

    const chunkCountRow = db.prepare('SELECT COUNT(*) as cnt FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ? AND source = ?').get(profileId, 'profile_kb', file.name);
    const hasChunks = chunkCountRow && chunkCountRow.cnt > 0;

    if (hasChunks && file.lastIndexedMtime === currentMtime) {
      console.log(`[RAG Indexer] Skipping unmodified file: ${file.name}`);
      continue;
    }

    console.log(`[RAG Indexer] Indexing/Re-indexing file: ${file.name}`);

    deleteChunksFromDb(profileId, 'profile_kb', file.name);

    try {
      if (sender) {
        sender.send('vectorization-progress', {
          type: 'profile',
          id: profileId,
          status: 'indexing',
          fileName: file.name,
          current: 0,
          total: 100
        });
      }

      const fileText = await extractTextFromFile(file.internalPath);
      const chunks = chunkText(fileText, chunkSize);

      const vectors = await vectorizeChunks(chunks, file.name, (curr, tot) => {
        if (sender) {
          sender.send('vectorization-progress', {
            type: 'profile',
            id: profileId,
            status: 'indexing',
            fileName: file.name,
            current: curr,
            total: tot
          });
        }
      });

      insertChunksToDb(profileId, 'profile_kb', vectors);

      file.lastIndexedMtime = currentMtime;
      modified = true;
      console.log(`[RAG Indexer] Indexed ${chunks.length} chunks for ${file.name}`);
    } catch (err) {
      console.error(`[RAG Indexer] Failed to index ${file.name}:`, err);
      if (sender) {
        sender.send('vectorization-progress', {
          type: 'profile',
          id: profileId,
          status: 'error',
          fileName: file.name,
          error: err.message
        });
      }
    }
  }

  if (modified) {
    db.prepare('UPDATE writing_profiles SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(knowledgeFiles), profileId);
  }

  if (sender) {
    sender.send('vectorization-progress', {
      type: 'profile',
      id: profileId,
      status: 'completed'
    });
  }
}

async function indexChatKnowledgeBase(sender, chatId, knowledgeFilesInput) {
  const knowledgeFiles = typeof knowledgeFilesInput === 'string'
    ? JSON.parse(knowledgeFilesInput)
    : (knowledgeFilesInput || []);

  const kbDir = path.join(chatsDir, chatId, 'KnowledgeBase');
  if (!fs.existsSync(kbDir)) {
    fs.mkdirSync(kbDir, { recursive: true });
  }

  let chunkSize = 500;
  try {
    const rowAdvanced = db.prepare("SELECT value FROM settings WHERE key = 'advanced'").get();
    if (rowAdvanced) {
      const advanced = JSON.parse(rowAdvanced.value);
      chunkSize = parseInt(advanced.chunkSize, 10) || 500;
    }
  } catch (e) { }

  let modified = false;
  let indexedAny = false;

  const ragFiles = knowledgeFiles.filter(file => file.strategy === 'rag_search');

  const activeRagSources = new Set(ragFiles.map(f => f.name));
  const existingChunksSources = db.prepare('SELECT DISTINCT source FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?').all(chatId, 'chat_kb').map(r => r.source);

  for (const src of existingChunksSources) {
    const allKnownFiles = new Set(knowledgeFiles.map(f => f.name));
    if (allKnownFiles.has(src) && !activeRagSources.has(src)) {
      console.log(`[Chat RAG Indexer] Garbage collecting chunks for chat file: ${src}`);
      deleteChunksFromDb(chatId, 'chat_kb', src);
      modified = true;
    }
  }

  for (const src of existingChunksSources) {
    const allKnownFiles = new Set(knowledgeFiles.map(f => f.name));
    if (!allKnownFiles.has(src)) {
      // Don't GC manual snippets, they are not represented in knowledgeFiles
      const onlyManual = db.prepare(
        "SELECT COUNT(*) AS cnt FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ? AND source = ? AND id NOT LIKE 'manual_%' AND id NOT LIKE 'mem_%'"
      ).get(chatId, 'chat_kb', src);
      if (onlyManual.cnt === 0) continue;

      console.log(`[Chat RAG Indexer] Garbage collecting deleted chat file chunks: ${src}`);
      deleteChunksFromDb(chatId, 'chat_kb', src);
      modified = true;
    }
  }

  for (const file of ragFiles) {
    if (!file.internalPath || !fs.existsSync(file.internalPath)) {
      console.warn(`[Chat RAG Indexer] File not found: ${file.internalPath}`);
      continue;
    }

    let currentMtime = 0;
    try {
      currentMtime = fs.statSync(file.internalPath).mtimeMs;
    } catch (err) {
      console.warn(`[Chat RAG Indexer] Failed to stat file: ${file.internalPath}`, err);
      continue;
    }

    const chunkCountRow = db.prepare('SELECT COUNT(*) as cnt FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ? AND source = ?').get(chatId, 'chat_kb', file.name);
    const hasChunks = chunkCountRow && chunkCountRow.cnt > 0;

    if (hasChunks && file.lastIndexedMtime === currentMtime) {
      console.log(`[Chat RAG Indexer] Skipping unmodified file: ${file.name}`);
      continue;
    }

    console.log(`[Chat RAG Indexer] Indexing/Re-indexing file: ${file.name}`);

    deleteChunksFromDb(chatId, 'chat_kb', file.name);

    try {
      if (sender) {
        sender.send('vectorization-progress', {
          type: 'chat',
          id: chatId,
          status: 'indexing',
          fileName: file.name,
          current: 0,
          total: 100
        });
      }

      const fileText = await extractTextFromFile(file.internalPath);
      const chunks = chunkText(fileText, chunkSize);

      const vectors = await vectorizeChunks(chunks, file.name, (curr, tot) => {
        if (sender) {
          sender.send('vectorization-progress', {
            type: 'chat',
            id: chatId,
            status: 'indexing',
            fileName: file.name,
            current: curr,
            total: tot
          });
        }
      });

      insertChunksToDb(chatId, 'chat_kb', vectors);

      file.lastIndexedMtime = currentMtime;
      indexedAny = true;
      modified = true;
      console.log(`[Chat RAG Indexer] Indexed ${chunks.length} chunks for ${file.name}`);
    } catch (err) {
      console.error(`[Chat RAG Indexer] Failed to index ${file.name}:`, err);
      if (sender) {
        sender.send('vectorization-progress', {
          type: 'chat',
          id: chatId,
          status: 'error',
          fileName: file.name,
          error: err.message
        });
      }
    }
  }

  // Indexing takes a while, so only the index state is written onto the list as it is now.
  if (modified) {
    const indexed = ragFiles
      .filter(file => file.lastIndexedMtime != null)
      .map(file => ({ name: file.name, changes: { lastIndexedMtime: file.lastIndexedMtime } }));
    const row = db.prepare('SELECT knowledgeFiles FROM chats WHERE id = ?').get(chatId);
    if (row) db.prepare('UPDATE chats SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(applyKnowledgeFileChanges(row.knowledgeFiles, { patch: indexed })), chatId);
  }

  if (sender && indexedAny) {
    sender.send('vectorization-progress', {
      type: 'chat',
      id: chatId,
      status: 'completed'
    });
  }
}


// --- API CONNECTIONS IPC HANDLERS ---
// Whether an API profile has usable credentials for its provider's shape (key, customConfig,
// or none for local). Accepts a raw row (encrypted fields).
function apiProfileHasCredentials(row) {
  if (!row) return false;
  const provider = (row.provider || '').toLowerCase();
  let cfg = {};
  try { cfg = JSON.parse(db.decryptApiKey(row.customConfig) || '{}'); } catch (e) {}
  switch (provider) {
    case 'local':
      return true; // local endpoint needs no key
    case 'aws bedrock':
      return !!(cfg.awsAccessKeyId && cfg.awsSecretAccessKey);
    case 'vertex ai':
      return !!(cfg.gcpServiceAccount && cfg.gcpProjectId);
    default:
      return !!db.decryptApiKey(row.apiKey);
  }
}

ipcMain.handle('list-provider-models', async (event, payload) => {
  try {
    return { success: true, models: await listProviderModels(payload || {}) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-api-profiles', async () => {
  try {
    await refreshLocalContextWindows(db);
    const detected = detectedContextWindows();
    const rows = db.prepare('SELECT * FROM api_profiles').all();
    return rows.map(r => ({
      ...r,
      apiKey: db.decryptApiKey(r.apiKey),
      customConfig: db.decryptApiKey(r.customConfig),
      models: JSON.parse(r.models || '[]'),
      hasCredentials: apiProfileHasCredentials(r),
      detectedContextWindow: detected[r.id] || null
    }));
  } catch (e) {
    console.error("Error fetching API profiles:", e);
    return [];
  }
});

// Optional context window of the model behind a connection. Empty means no
// connection limit; a set value stays inside the bounds of the workspace limit.
function normalizeConnectionContextWindow(value) {
  if (value == null || String(value).trim() === '') return null;
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return normalizeMaxApiPayload(parsed);
}

ipcMain.handle('save-api-profile', async (event, profile) => {
  try {
    const insert = db.prepare(`
      INSERT OR REPLACE INTO api_profiles (id, name, provider, baseUrl, apiKey, customConfig, models, contextWindow)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const encryptedKey = db.encryptApiKey(profile.apiKey || '');
    const encryptedConfig = db.encryptApiKey(profile.customConfig || '');
    insert.run(
      profile.id,
      profile.name,
      profile.provider,
      profile.baseUrl || '',
      encryptedKey,
      encryptedConfig,
      typeof profile.models === 'string' ? profile.models : JSON.stringify(profile.models || []),
      normalizeConnectionContextWindow(profile.contextWindow)
    );
    // A changed address or model may point at a server running with another context size.
    await refreshContextWindow({
      ...profile,
      models: typeof profile.models === 'string' ? profile.models : JSON.stringify(profile.models || [])
    }, fetch, { force: true }).catch(() => {});
    return { success: true };
  } catch (e) {
    console.error("Error saving API profile:", e);
    throw e;
  }
});

ipcMain.handle('delete-api-profile', async (event, id) => {
  try {
    const { embeddingReleased } = db.transaction(() => {
      db.prepare('DELETE FROM api_profiles WHERE id = ?').run(id);
      db.prepare('DELETE FROM token_calibration WHERE apiProfileId = ?').run(id);
      return db.releaseMissingConnections();
    })();
    require('./features/llm/token-calibration').forgetTokenCalibration(id);
    if (embeddingReleased) performReindexIfNeeded();
    return { success: true, embeddingReleased };
  } catch (e) {
    console.error("Error deleting API profile:", e);
    throw e;
  }
});

// --- AI/WRITING PROFILES IPC HANDLERS ---
ipcMain.handle('get-writing-profiles', async () => {
  try {
    const rows = db.prepare('SELECT * FROM writing_profiles').all();
    const apiRows = db.prepare('SELECT * FROM api_profiles').all();
    const apiById = new Map(apiRows.map(a => [a.id, a]));
    return rows.map(r => {
      const linkedApi = r.apiProfileId ? apiById.get(r.apiProfileId) : null;
      // Single source of truth for every active-profile picker and the invocation guard.
      const needsSetup = !r.apiProfileId || !r.model || !apiProfileHasCredentials(linkedApi);
      return {
        ...r,
        knowledgeFiles: JSON.parse(r.knowledgeFiles || '[]'),
        manualMode: r.manualMode === 1,
        isAgentic: r.isAgentic === 1,
        needsSetup
      };
    });
  } catch (e) {
    console.error("Error fetching writing profiles:", e);
    return [];
  }
});

ipcMain.handle('save-writing-profile', async (event, profile) => {
  try {
    const exists = db.prepare('SELECT id, knowledgeFiles FROM writing_profiles WHERE id = ?').get(profile.id);
    const newKbStr = typeof profile.knowledgeFiles === 'string' ? profile.knowledgeFiles : JSON.stringify(profile.knowledgeFiles || []);
    let kbChanged = true;
    if (exists) {
      kbChanged = (exists.knowledgeFiles !== newKbStr);
    }

    if (exists) {
      const update = db.prepare(`
        UPDATE writing_profiles SET
          name = ?, description = ?, color = ?, apiProfileId = ?, model = ?, temperature = ?, maxTokens = ?,
          systemPrompt = ?, knowledgeFiles = ?, manualMode = ?, manualJson = ?, isAgentic = ?, agenticPrompt = ?,
          agenticMaxTurns = ?, resultChannel = ?, contextWindow = ?, syncToCloud = ?
        WHERE id = ?
      `);
      update.run(
        profile.name,
        profile.description || '',
        profile.color || '#FBCB2D',
        profile.apiProfileId,
        profile.model,
        profile.temperature ?? 0.7,
        profile.maxTokens ?? 2048,
        profile.systemPrompt || '',
        newKbStr,
        profile.manualMode ? 1 : 0,
        profile.manualJson || '',
        profile.isAgentic ? 1 : 0,
        profile.agenticPrompt || '',
        profile.agenticMaxTurns ?? 3,
        profile.resultChannel || 'replacement',
        profile.contextWindow ?? 8192,
        profile.syncToCloud ?? 0,
        profile.id
      );
    } else {
      const insert = db.prepare(`
        INSERT INTO writing_profiles (
          id, name, description, color, apiProfileId, model, temperature, maxTokens,
          systemPrompt, knowledgeFiles, manualMode, manualJson, isAgentic, agenticPrompt, agenticMaxTurns,
          resultChannel, contextWindow, syncToCloud
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insert.run(
        profile.id,
        profile.name,
        profile.description || '',
        profile.color || '#FBCB2D',
        profile.apiProfileId,
        profile.model,
        profile.temperature ?? 0.7,
        profile.maxTokens ?? 2048,
        profile.systemPrompt || '',
        newKbStr,
        profile.manualMode ? 1 : 0,
        profile.manualJson || '',
        profile.isAgentic ? 1 : 0,
        profile.agenticPrompt || '',
        profile.agenticMaxTurns ?? 3,
        profile.resultChannel || 'replacement',
        profile.contextWindow ?? 8192,
        profile.syncToCloud ?? 0
      );
    }

    // An empty new profile must not index, or it emits a spurious completion event.
    let parsedKb = [];
    try { parsedKb = JSON.parse(newKbStr); } catch (e) { parsedKb = []; }

    if (kbChanged && (parsedKb.length > 0 || exists)) {
      indexProfileKnowledgeBase(event.sender, profile.id, profile.knowledgeFiles).catch(e => {
        console.error("Background profile indexing error:", e);
      });
    }

    return { success: true };
  } catch (e) {
    console.error("Error saving writing profile:", e);
    throw e;
  }
});

ipcMain.handle('delete-writing-profile', async (event, id) => {
  try {
    db.transaction(() => {
      db.prepare('DELETE FROM writing_profiles WHERE id = ?').run(id);
      db.prepare("DELETE FROM constant_memory WHERE ownerId = ? AND ownerType = 'profile'").run(id);
      db.prepare("DELETE FROM knowledge_chunks WHERE ownerId = ? AND ownerType = 'profile_kb'").run(id);
    })();

    const profileFolder = path.join(profilesDir, id);
    if (fs.existsSync(profileFolder)) {
      fs.rmSync(profileFolder, { recursive: true, force: true });
    }

    return { success: true };
  } catch (e) {
    console.error("Error deleting writing profile:", e);
    throw e;
  }
});

// --- LOCAL AI ENGINE MANAGERS ---

const ENGINE_ASSETS = {
  'win32-x64': {
    url: 'https://github.com/Kallamo/Kallamo/releases/download/engine-onnx-1.24.3/onnxruntime-node-1.24.3-win32-x64.zip',
    sha256: '34df0f5957732f8da940fb6acd6869b341496d48fcfeb8aac8aa74d98104c67e'
  },
  'win32-arm64': {
    url: 'https://github.com/Kallamo/Kallamo/releases/download/engine-onnx-1.24.3/onnxruntime-node-1.24.3-win32-arm64.zip',
    sha256: 'c92b91cf4fd34a110cba1ea1fde630ea44f6dea2213955ff6af1fe4fbcac592c'
  },
  'darwin-arm64': {
    url: 'https://github.com/Kallamo/Kallamo/releases/download/engine-onnx-1.24.3/onnxruntime-node-1.24.3-darwin-arm64.zip',
    sha256: '1bc4a3f428875f057183741e2cd70f5e758e2fe720297d5f851e32288cb18d13'
  },
  'linux-x64': {
    url: 'https://github.com/Kallamo/Kallamo/releases/download/engine-onnx-1.24.3/onnxruntime-node-1.24.3-linux-x64.zip',
    sha256: 'b1a9adde0a0558a0e1b6712429285ec9c8b41a7c35ee9361b20382fc9f5eef24'
  },
  'linux-arm64': {
    url: 'https://github.com/Kallamo/Kallamo/releases/download/engine-onnx-1.24.3/onnxruntime-node-1.24.3-linux-arm64.zip',
    sha256: '07c75780822c2a2ee0b5b0fc187cd68aaea4f51b534e0a4d06c854b617002723'
  }
};

function downloadFileWithProgress(url, destPath, progressCallback, abortSignal) {
  return new Promise((resolve, reject) => {
    const cleanupAndReject = (err) => {
      try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch {}
      reject(err);
    };

    function get(currentUrl, redirectsLeft = 5) {
      const req = https.get(currentUrl, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume(); // drain
          if (redirectsLeft <= 0) return cleanupAndReject(new Error('Too many redirects'));
          return get(res.headers.location, redirectsLeft - 1);
        }

        if (res.statusCode !== 200) {
          res.resume();
          return cleanupAndReject(new Error(`Download failed: HTTP ${res.statusCode}`));
        }

        const total = parseInt(res.headers['content-length'], 10) || 0;
        let loaded = 0;
        const file = fs.createWriteStream(destPath);

        res.on('data', (c) => {
          loaded += c.length;
          if (progressCallback) progressCallback(loaded, total);
        });

        res.pipe(file); // backpressure handled by pipe
        file.on('finish', () => file.close(() => resolve())); // resolve only after flush
        file.on('error', cleanupAndReject);
        res.on('error', cleanupAndReject);
      });

      req.setTimeout(60000, () => req.destroy(new Error('Download timed out')));
      req.on('error', cleanupAndReject);

      if (abortSignal) {
        abortSignal.addEventListener('abort', () => req.destroy(new Error('Download cancelled')), { once: true });
      }
    }
    get(url);
  });
}

function computeSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (data) => hash.update(data));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', (err) => reject(err));
  });
}

function safeSend(sender, channel, data) {
  if (sender && !sender.isDestroyed()) {
    sender.send(channel, data);
  }
}

ipcMain.handle('get-engine-status', async (event) => {
  try {
    const { isLocalEngineInstalled } = require('./rag-service');
    return {
      installed: isLocalEngineInstalled(),
      platform: process.platform,
      arch: process.arch
    };
  } catch (e) {
    console.error("Error checking engine status:", e);
    throw e;
  }
});

let isDownloadingEngine = false;
let activeDownloadAbort = null;

async function executeEngineDownload(sender, isBackground = false) {
  if (isDownloadingEngine) {
    throw new Error('An engine download is already in progress.');
  }

  const { runtimeDir, isLocalEngineInstalled } = require('./rag-service');
  const tempZip = path.join(runtimeDir, 'engine-download-temp.zip');
  const stagingDir = path.join(runtimeDir, 'staging');
  const finalDir = path.join(runtimeDir, 'node_modules', 'onnxruntime-node');

  const abortController = new AbortController();
  activeDownloadAbort = abortController;

  try {
    isDownloadingEngine = true;
    const platformKey = `${process.platform}-${process.arch}`;
    const asset = ENGINE_ASSETS[platformKey];

    if (!asset) {
      throw new Error(`Local AI Engine is not supported on this platform: ${platformKey}`);
    }

    if (!fs.existsSync(runtimeDir)) {
      fs.mkdirSync(runtimeDir, { recursive: true });
    }

    safeSend(sender, 'download-engine-progress', { status: 'downloading', loaded: 0, total: 100, percent: 0, isBackground });

    await downloadFileWithProgress(asset.url, tempZip, (loaded, total) => {
      const percent = total > 0 ? Math.round((loaded / total) * 100) : 0;
      safeSend(sender, 'download-engine-progress', { status: 'downloading', loaded, total, percent, isBackground });
    }, abortController.signal);

    safeSend(sender, 'download-engine-progress', { status: 'verifying', percent: 100, isBackground });

    if (asset.sha256 && asset.sha256 !== 'mock_sha256_placeholder' && !asset.sha256.startsWith('YOUR_')) {
      const computedHash = await computeSha256(tempZip);
      if (computedHash !== asset.sha256) {
        throw new Error(`SHA-256 integrity check failed. Expected: ${asset.sha256}, Got: ${computedHash}`);
      }
    } else {
      console.warn(`[Engine Download] Skipping checksum verification (mock or unset hash).`);
    }

    // Extraction goes to staging first, so a truncated or foreign bundle never lands
    // on top of a working install.
    safeSend(sender, 'download-engine-progress', { status: 'extracting', percent: 100, isBackground });

    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
    fs.mkdirSync(stagingDir, { recursive: true });

    const zip = new AdmZip(tempZip);
    const entries = zip.getEntries();
    const hasNestedNodeModules = entries.some(e => e.entryName.startsWith('node_modules/'));
    const stagingTarget = hasNestedNodeModules
      ? stagingDir  // zip has node_modules/ prefix, so extract at staging root
      : path.join(stagingDir, 'onnxruntime-node');

    if (!fs.existsSync(stagingTarget)) {
      fs.mkdirSync(stagingTarget, { recursive: true });
    }
    zip.extractAllTo(stagingTarget, true);

    const stagedOnnxDir = hasNestedNodeModules
      ? path.join(stagingDir, 'node_modules', 'onnxruntime-node')
      : path.join(stagingDir, 'onnxruntime-node');

    const stagedPackageJson = path.join(stagedOnnxDir, 'package.json');
    if (!fs.existsSync(stagedPackageJson)) {
      throw new Error('Extraction failed: package.json not found in the staged engine package. The zip structure may be invalid.');
    }

    const { findNodeBinary } = require('./rag-service');
    if (typeof findNodeBinary === 'function' && !findNodeBinary(stagedOnnxDir)) {
      throw new Error('Extraction failed: Native .node binary not found in the staged engine package. The bundle may be corrupt or for a different platform.');
    }

    // The swap only runs once staging is verified, which is what keeps a failed download
    // from leaving the app without an engine.
    const nodeModulesDir = path.join(runtimeDir, 'node_modules');
    if (!fs.existsSync(nodeModulesDir)) {
      fs.mkdirSync(nodeModulesDir, { recursive: true });
    }
    if (fs.existsSync(finalDir)) {
      fs.rmSync(finalDir, { recursive: true, force: true });
    }
    fs.renameSync(stagedOnnxDir, finalDir);

    safeSend(sender, 'download-engine-progress', { status: 'completed', percent: 100, isBackground });

    if (isBackground) {
      console.log('[Auto-Download] Download completed successfully. Initiating background re-indexing...');
      performReindexIfNeeded();
    }

    return { success: true };
  } catch (e) {
    console.error("Error downloading local engine:", e);
    const networkCodes = ['ENOTFOUND', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN'];
    let errorMsg;
    if (e.message === 'Download cancelled') {
      errorMsg = 'Download was cancelled.';
    } else if (e.code && networkCodes.includes(e.code) || /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN|timed out/i.test(e.message)) {
      errorMsg = "No internet connection. Check your network and try again.";
    } else {
      errorMsg = e.message;
    }
    safeSend(sender, 'download-engine-progress', { status: 'error', error: errorMsg, isBackground });
    throw e;
  } finally {
    isDownloadingEngine = false;
    activeDownloadAbort = null;

    if (fs.existsSync(tempZip)) {
      try { fs.unlinkSync(tempZip); } catch (err) {
        console.error("Failed to delete temp engine zip:", err);
      }
    }
    if (fs.existsSync(stagingDir)) {
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch (err) {
        console.error("Failed to delete staging directory:", err);
      }
    }
  }
}

ipcMain.handle('cancel-engine-download', async () => {
  if (activeDownloadAbort) {
    activeDownloadAbort.abort();
    return { success: true };
  }
  return { success: false, reason: 'No active download' };
});

ipcMain.handle('download-engine', async (event) => {
  return executeEngineDownload(event.sender, false);
});

ipcMain.handle('delete-engine', async (event) => {
  try {
    const { runtimeDir, resetLocalEngine } = require('./rag-service');
    if (fs.existsSync(runtimeDir)) {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
    // Reset in-memory engine state so a same-session re-download/re-init works cleanly
    resetLocalEngine();
    return { success: true };
  } catch (e) {
    console.error("Error deleting local engine:", e);
    throw e;
  }
});

// The whole source travels, so the importer restores a consistent chunk set without re-chunking.
// Manual snippets travel in manual_blocks.json.
function collectEditedSearchableChunks(ownerId, ownerType) {
  const editedSources = db.prepare(
    "SELECT DISTINCT source FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ? AND manuallyEdited = 1 AND id NOT LIKE 'manual_%' AND id NOT LIKE 'mem_%'"
  ).all(ownerId, ownerType).map(r => r.source);
  if (editedSources.length === 0) return [];

  const selectChunks = db.prepare(
    "SELECT id, source, text, manuallyEdited FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ? AND source = ? AND id NOT LIKE 'manual_%' AND id NOT LIKE 'mem_%' ORDER BY createdAt, rowid"
  );
  const out = [];
  for (const source of editedSources) {
    for (const v of selectChunks.all(ownerId, ownerType, source)) {
      let cleanText = v.text || '';
      if (cleanText.startsWith('Document:') && cleanText.includes('\nContent: ')) {
        cleanText = cleanText.substring(cleanText.indexOf('\nContent: ') + 10);
      }
      let keywords = [];
      const tagsMatch = v.text ? v.text.match(/Tags: (.*)\n/) : null;
      if (tagsMatch && tagsMatch[1]) {
        keywords = tagsMatch[1].split(',').map(k => k.trim());
      }
      out.push({
        source: v.source,
        text: cleanText,
        keywords,
        manuallyEdited: v.manuallyEdited === 1
      });
    }
  }
  return out;
}

// Re-embeds with the local model and marks the file indexed at its mtime, so the indexer
// won't re-chunk it and discard the edits. `files` is mutated in place.
async function restoreSearchableChunks(ownerId, ownerType, sidecarChunks, renameMap, files) {
  if (!Array.isArray(sidecarChunks) || sidecarChunks.length === 0) return;

  const bySource = new Map();
  for (const c of sidecarChunks) {
    const importedName = (renameMap && renameMap[c.source]) || c.source;
    if (!bySource.has(importedName)) bySource.set(importedName, []);
    bySource.get(importedName).push(c);
  }

  const insertChunk = db.prepare(`
    INSERT OR REPLACE INTO knowledge_chunks (id, ownerId, ownerType, source, text, vector, createdAt, tokenCount, enabled, manuallyEdited)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const [importedName, chunks] of bySource.entries()) {
    // Drop anything previously indexed for this source to avoid duplicate chunks.
    deleteChunksFromDb(ownerId, ownerType, importedName);

    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      const cleanKeywords = Array.isArray(c.keywords)
        ? c.keywords.map(k => { const t = k.trim().toLowerCase(); return t.startsWith('#') ? t : `#${t}`; }).filter(Boolean)
        : [];
      const vectorData = await vectorizeChunks([c.text], importedName, null, cleanKeywords);
      const chunk = vectorData[0] || null;
      if (!chunk) continue;
      const chunkId = `chunk_${Date.now()}_${Math.random().toString(36).substring(2, 7)}_${i}`;
      const textToStore = chunk.text;
      db.transaction(() => {
        insertChunk.run(
          chunkId, ownerId, ownerType, importedName, textToStore,
          JSON.stringify(chunk.vector), Date.now(), countTokens(textToStore), 1,
          c.manuallyEdited ? 1 : 0
        );
      })();
    }

    const fileEntry = files && files.find(f => f.name === importedName);
    if (fileEntry) {
      fileEntry.strategy = 'rag_search';
      try {
        if (fileEntry.internalPath && fs.existsSync(fileEntry.internalPath)) {
          fileEntry.lastIndexedMtime = fs.statSync(fileEntry.internalPath).mtimeMs;
        }
      } catch (e) { /* leave mtime unset; indexer will re-chunk as a fallback */ }
    }
  }
}

ipcMain.handle('export-ai-profile', async (event, { profile, exportKb }) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const saveResult = await dialog.showSaveDialog(win, {
      title: 'Export AI Profile',
      defaultPath: `${profile.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_profile.klp`,
      filters: [{ name: 'Kallamo Profile Package', extensions: ['klp'] }]
    });

    if (saveResult.canceled || !saveResult.filePath) {
      return { success: false, canceled: true };
    }

    event.sender.send('export-progress', { progress: 10, status: 'Initializing export container...' });
    const zip = new AdmZip();

    event.sender.send('export-progress', { progress: 20, status: 'Compiling profile settings...' });
    const profileJson = JSON.stringify({
      ...profile,
      apiProfileId: '',
      model: ''
    }, null, 2);
    zip.addFile('profile.json', Buffer.from(profileJson, 'utf8'));

    if (exportKb) {
      event.sender.send('export-progress', { progress: 30, status: 'Gathering knowledge base configuration...' });

      const manualBlocks = [];
      const chunks = db.prepare('SELECT id, source, text, vector, createdAt FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?').all(profile.id, 'profile_kb');
      chunks.forEach((v) => {
        if (v.id && (v.id.startsWith('mem_') || v.id.startsWith('manual_'))) {
          let cleanText = v.text || '';
          if (cleanText.startsWith('Document:') && cleanText.includes('\nContent: ')) {
            cleanText = cleanText.substring(cleanText.indexOf('\nContent: ') + 10);
          }
          let keywords = [];
          const tagsMatch = v.text ? v.text.match(/Tags: (.*)\n/) : null;
          if (tagsMatch && tagsMatch[1]) {
            keywords = tagsMatch[1].split(',').map(k => k.trim());
          }
          manualBlocks.push({
            source: v.source,
            text: cleanText,
            keywords: keywords
          });
        }
      });
      zip.addFile('manual_blocks.json', Buffer.from(JSON.stringify(manualBlocks, null, 2), 'utf8'));

      const editedChunks = collectEditedSearchableChunks(profile.id, 'profile_kb');
      if (editedChunks.length > 0) {
        zip.addFile('searchable_chunks.json', Buffer.from(JSON.stringify(editedChunks, null, 2), 'utf8'));
      }

      const profileRow = db.prepare('SELECT knowledgeFiles FROM writing_profiles WHERE id = ?').get(profile.id);
      if (profileRow && profileRow.knowledgeFiles) {
        try {
          const fileList = JSON.parse(profileRow.knowledgeFiles);
          const totalFiles = fileList.length;
          for (let i = 0; i < totalFiles; i++) {
            const file = fileList[i];
            if (file.internalPath && fs.existsSync(file.internalPath)) {
              const filePercent = Math.round(30 + ((i / totalFiles) * 50));
              event.sender.send('export-progress', { progress: filePercent, status: `Adding file: ${file.name}...` });
              zip.addLocalFile(file.internalPath, 'files');
            }
          }
        } catch (err) {
          console.error("Error reading profile files for export:", err);
        }
      }
    }

    event.sender.send('export-progress', { progress: 85, status: 'Compressing and writing archive...' });
    zip.writeZip(saveResult.filePath);

    event.sender.send('export-progress', { progress: 100, status: 'Export completed successfully!' });
    return { success: true };
  } catch (e) {
    console.error("Error exporting AI profile:", e);
    throw e;
  }
});

ipcMain.handle('import-ai-profile', async (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const openResult = await dialog.showOpenDialog(win, {
      title: 'Import AI Profile',
      filters: [{ name: 'Kallamo Profile Package', extensions: ['klp'] }],
      properties: ['openFile']
    });

    if (openResult.canceled || openResult.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const filePath = openResult.filePaths[0];
    event.sender.send('import-progress', { progress: 10, status: 'Reading profile package archive...' });
    const zip = new AdmZip(filePath);

    const profileEntry = zip.getEntry('profile.json');
    if (!profileEntry) {
      throw new Error('Invalid package: profile.json not found inside package.');
    }

    const profileJson = zip.readAsText(profileEntry);
    const importedProfile = JSON.parse(profileJson);

    let newProfileId = importedProfile.id;
    let newProfileName = importedProfile.name;

    const idExists = db.prepare('SELECT id FROM writing_profiles WHERE id = ?').get(newProfileId);
    const nameExists = db.prepare('SELECT id FROM writing_profiles WHERE name = ?').get(newProfileName);

    if (idExists || nameExists) {
      newProfileId = 'profile_' + Math.random().toString(36).substr(2, 9);
      newProfileName = `${newProfileName} - Imported`;
    }

    importedProfile.apiProfileId = '';
    importedProfile.model = '';

    const knowledgeFilesMetadata = [];
    const kbDir = path.join(profilesDir, newProfileId, 'KnowledgeBase');

    const manualBlocksEntry = zip.getEntry('manual_blocks.json');
    const filesEntries = zip.getEntries().filter(entry => entry.entryName.startsWith('files/') && !entry.isDirectory);

    if (manualBlocksEntry || filesEntries.length > 0) {
      if (!fs.existsSync(kbDir)) {
        fs.mkdirSync(kbDir, { recursive: true });
      }

      event.sender.send('import-progress', { progress: 20, status: 'Extracting knowledge base files...' });

      const totalFiles = filesEntries.length;
      for (let i = 0; i < totalFiles; i++) {
        const entry = filesEntries[i];
        const fileName = path.basename(entry.entryName);
        const destPath = path.join(kbDir, fileName);

        const filePercent = Math.round(20 + ((i / totalFiles) * 50));
        event.sender.send('import-progress', { progress: filePercent, status: `Extracting ${fileName}...` });

        const contentBuffer = entry.getData();
        fs.writeFileSync(destPath, contentBuffer);

        knowledgeFilesMetadata.push({
          name: fileName,
          originalPath: '',
          internalPath: destPath,
          size: contentBuffer.length,
          strategy: 'full_context'
        });
      }

      if (manualBlocksEntry) {
        event.sender.send('import-progress', { progress: 70, status: 'Extracting manual snippets...' });
        const manualBlocksText = zip.readAsText(manualBlocksEntry);
        const manualBlocks = JSON.parse(manualBlocksText);

        const totalBlocks = manualBlocks.length;
        for (let i = 0; i < totalBlocks; i++) {
          const block = manualBlocks[i];
          const blockPercent = Math.round(70 + ((i / totalBlocks) * 20));
          event.sender.send('import-progress', { progress: blockPercent, status: `Vectorizing manual snippet: ${block.source}...` });

          const newBlockId = `manual_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
          const cleanKeywords = Array.isArray(block.keywords)
            ? block.keywords.map(k => {
              const trimmed = k.trim().toLowerCase();
              return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
            }).filter(Boolean)
            : [];

          const vectors = await vectorizeChunks([block.text], block.source, null, cleanKeywords);
          const chunk = vectors[0] || null;
          if (chunk) {
            chunk.id = newBlockId;
            chunk.keywords = cleanKeywords;
            insertChunksToDb(newProfileId, 'profile_kb', [chunk]);
          }
        }
      }

      const searchableEntry = zip.getEntry('searchable_chunks.json');
      if (searchableEntry) {
        event.sender.send('import-progress', { progress: 90, status: 'Restoring edited searchable chunks...' });
        try {
          const sidecar = JSON.parse(zip.readAsText(searchableEntry));
          await restoreSearchableChunks(newProfileId, 'profile_kb', sidecar, null, knowledgeFilesMetadata);
        } catch (err) {
          console.error("Error restoring searchable chunks during profile import:", err);
        }
      }
    }

    event.sender.send('import-progress', { progress: 95, status: 'Saving profile to database...' });

    const insert = db.prepare(`
      INSERT INTO writing_profiles (
        id, name, description, color, apiProfileId, model, temperature, maxTokens,
        systemPrompt, knowledgeFiles, manualMode, manualJson, isAgentic, agenticPrompt, agenticMaxTurns, syncToCloud
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insert.run(
      newProfileId,
      newProfileName,
      importedProfile.description || '',
      importedProfile.color || '#FBCB2D',
      '',
      '',
      importedProfile.temperature ?? 0.7,
      importedProfile.maxTokens ?? 2048,
      importedProfile.systemPrompt || '',
      JSON.stringify(knowledgeFilesMetadata),
      importedProfile.manualMode ? 1 : 0,
      importedProfile.manualJson || '',
      importedProfile.isAgentic ? 1 : 0,
      importedProfile.agenticPrompt || '',
      importedProfile.agenticMaxTurns ?? 3,
      importedProfile.syncToCloud ?? 0
    );

    event.sender.send('import-progress', { progress: 100, status: 'Import completed successfully!' });

    if (knowledgeFilesMetadata.length > 0) {
      indexProfileKnowledgeBase(event.sender, newProfileId, knowledgeFilesMetadata).catch(e => {
        console.error("Background profile indexing error during import:", e);
      });
    }

    return {
      success: true,
      profile: {
        id: newProfileId,
        name: newProfileName,
        description: importedProfile.description || '',
        color: importedProfile.color || '#FBCB2D',
        apiProfileId: '',
        model: '',
        temperature: importedProfile.temperature ?? 0.7,
        maxTokens: importedProfile.maxTokens ?? 2048,
        systemPrompt: importedProfile.systemPrompt || '',
        knowledgeFiles: knowledgeFilesMetadata,
        manualMode: importedProfile.manualMode === 1 || importedProfile.manualMode === true,
        manualJson: importedProfile.manualJson || '',
        isAgentic: importedProfile.isAgentic === 1 || importedProfile.isAgentic === true,
        agenticPrompt: importedProfile.agenticPrompt || '',
        agenticMaxTurns: importedProfile.agenticMaxTurns ?? 3,
        syncToCloud: importedProfile.syncToCloud ?? 0
      }
    };
  } catch (e) {
    console.error("Error importing AI profile:", e);
    throw e;
  }
});

ipcMain.handle('export-knowledge-base', async (event, { profileId, profileName }) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const saveResult = await dialog.showSaveDialog(win, {
      title: 'Export Knowledge Base',
      defaultPath: `${profileName.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_kb.klkb`,
      filters: [{ name: 'Kallamo KB Package', extensions: ['klkb'] }]
    });

    if (saveResult.canceled || !saveResult.filePath) {
      return { success: false, canceled: true };
    }

    event.sender.send('export-progress', { progress: 10, status: 'Gathering knowledge base configurations...' });
    const zip = new AdmZip();

    const manualBlocks = [];
    const chunks = db.prepare('SELECT id, source, text, vector, createdAt FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?').all(profileId, 'profile_kb');
    chunks.forEach((v) => {
      if (v.id && (v.id.startsWith('mem_') || v.id.startsWith('manual_'))) {
        let cleanText = v.text || '';
        if (cleanText.startsWith('Document:') && cleanText.includes('\nContent: ')) {
          cleanText = cleanText.substring(cleanText.indexOf('\nContent: ') + 10);
        }
        let keywords = [];
        const tagsMatch = v.text ? v.text.match(/Tags: (.*)\n/) : null;
        if (tagsMatch && tagsMatch[1]) {
          keywords = tagsMatch[1].split(',').map(k => k.trim());
        }
        manualBlocks.push({
          source: v.source,
          text: cleanText,
          keywords: keywords
        });
      }
    });
    zip.addFile('manual_blocks.json', Buffer.from(JSON.stringify(manualBlocks, null, 2), 'utf8'));

    const editedChunks = collectEditedSearchableChunks(profileId, 'profile_kb');
    if (editedChunks.length > 0) {
      zip.addFile('searchable_chunks.json', Buffer.from(JSON.stringify(editedChunks, null, 2), 'utf8'));
    }

    const profileRow = db.prepare('SELECT knowledgeFiles FROM writing_profiles WHERE id = ?').get(profileId);
    if (profileRow && profileRow.knowledgeFiles) {
      try {
        const fileList = JSON.parse(profileRow.knowledgeFiles);
        const totalFiles = fileList.length;
        for (let i = 0; i < totalFiles; i++) {
          const file = fileList[i];
          if (file.internalPath && fs.existsSync(file.internalPath)) {
            const filePercent = Math.round(10 + ((i / totalFiles) * 70));
            event.sender.send('export-progress', { progress: filePercent, status: `Adding file: ${file.name}...` });
            zip.addLocalFile(file.internalPath, 'files');
          }
        }
      } catch (err) {
        console.error("Error reading profile files for KB export:", err);
      }
    }

    event.sender.send('export-progress', { progress: 85, status: 'Compressing and writing archive...' });
    zip.writeZip(saveResult.filePath);

    event.sender.send('export-progress', { progress: 100, status: 'Knowledge Base exported successfully!' });
    return { success: true };
  } catch (e) {
    console.error("Error exporting Knowledge Base:", e);
    throw e;
  }
});

ipcMain.handle('import-knowledge-base', async (event, { profileId }) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const openResult = await dialog.showOpenDialog(win, {
      title: 'Import Knowledge Base',
      filters: [{ name: 'Kallamo KB Package', extensions: ['klkb'] }],
      properties: ['openFile']
    });

    if (openResult.canceled || openResult.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const filePath = openResult.filePaths[0];
    event.sender.send('import-progress', { progress: 10, status: 'Reading KB package archive...' });

    const zip = new AdmZip(filePath);
    const kbDir = path.join(profilesDir, profileId, 'KnowledgeBase');
    if (!fs.existsSync(kbDir)) {
      fs.mkdirSync(kbDir, { recursive: true });
    }

    const profileRow = db.prepare('SELECT knowledgeFiles FROM writing_profiles WHERE id = ?').get(profileId);
    const currentFiles = profileRow?.knowledgeFiles ? JSON.parse(profileRow.knowledgeFiles) : [];

    const filesEntries = zip.getEntries().filter(entry => entry.entryName.startsWith('files/') && !entry.isDirectory);
    const manualBlocksEntry = zip.getEntry('manual_blocks.json');
    const renameMap = {};

    event.sender.send('import-progress', { progress: 20, status: 'Extracting knowledge files...' });

    const totalFiles = filesEntries.length;
    for (let i = 0; i < totalFiles; i++) {
      const entry = filesEntries[i];
      let importFileName = path.basename(entry.entryName);
      let baseName = path.basename(importFileName, path.extname(importFileName));
      let ext = path.extname(importFileName);

      let fileCollision = currentFiles.some(f => f.name.toLowerCase() === importFileName.toLowerCase());
      while (fileCollision) {
        baseName = `${baseName}_Imported`;
        importFileName = `${baseName}${ext}`;
        fileCollision = currentFiles.some(f => f.name.toLowerCase() === importFileName.toLowerCase());
      }

      renameMap[path.basename(entry.entryName)] = importFileName;

      const destPath = path.join(kbDir, importFileName);
      const contentBuffer = entry.getData();
      fs.writeFileSync(destPath, contentBuffer);

      const filePercent = Math.round(20 + ((i / totalFiles) * 50));
      event.sender.send('import-progress', { progress: filePercent, status: `Extracting ${importFileName}...` });

      currentFiles.push({
        name: importFileName,
        originalPath: '',
        internalPath: destPath,
        size: contentBuffer.length,
        strategy: 'full_context'
      });
    }

    if (manualBlocksEntry) {
      event.sender.send('import-progress', { progress: 70, status: 'Extracting manual snippets...' });
      const manualBlocksText = zip.readAsText(manualBlocksEntry);
      const manualBlocks = JSON.parse(manualBlocksText);

      const totalBlocks = manualBlocks.length;
      for (let i = 0; i < totalBlocks; i++) {
        const block = manualBlocks[i];
        const blockPercent = Math.round(70 + ((i / totalBlocks) * 20));
        event.sender.send('import-progress', { progress: blockPercent, status: `Vectorizing manual snippet: ${block.source}...` });

        const newBlockId = `manual_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;

        let blockSource = block.source;
        const existingBlocks = db.prepare('SELECT source FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?').all(profileId, 'profile_kb');
        let blockCollision = existingBlocks.some(b => b.source.toLowerCase() === blockSource.toLowerCase());
        while (blockCollision) {
          blockSource = `${blockSource} - Imported`;
          blockCollision = existingBlocks.some(b => b.source.toLowerCase() === blockSource.toLowerCase());
        }

        const cleanKeywords = Array.isArray(block.keywords)
          ? block.keywords.map(k => {
            const trimmed = k.trim().toLowerCase();
            return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
          }).filter(Boolean)
          : [];

        const vectors = await vectorizeChunks([block.text], blockSource, null, cleanKeywords);
        const chunk = vectors[0] || null;
        if (chunk) {
          chunk.id = newBlockId;
          chunk.keywords = cleanKeywords;
          insertChunksToDb(profileId, 'profile_kb', [chunk]);
        }
      }
    }

    const searchableEntry = zip.getEntry('searchable_chunks.json');
    if (searchableEntry) {
      event.sender.send('import-progress', { progress: 90, status: 'Restoring edited searchable chunks...' });
      try {
        const sidecar = JSON.parse(zip.readAsText(searchableEntry));
        await restoreSearchableChunks(profileId, 'profile_kb', sidecar, renameMap, currentFiles);
      } catch (err) {
        console.error("Error restoring searchable chunks during KB import:", err);
      }
    }

    event.sender.send('import-progress', { progress: 95, status: 'Finalizing database configurations...' });
    const update = db.prepare('UPDATE writing_profiles SET knowledgeFiles = ? WHERE id = ?');
    update.run(JSON.stringify(currentFiles), profileId);

    event.sender.send('import-progress', { progress: 100, status: 'Knowledge Base imported successfully!' });

    if (currentFiles.length > 0) {
      indexProfileKnowledgeBase(event.sender, profileId, currentFiles).catch(e => {
        console.error("Background profile indexing error during KB import:", e);
      });
    }

    return { success: true };
  } catch (e) {
    console.error("Error importing Knowledge Base:", e);
    throw e;
  }
});

ipcMain.handle('export-chat-knowledge-base', async (event, { chatId, chatTitle }) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const saveResult = await dialog.showSaveDialog(win, {
      title: 'Export Workspace Knowledge Base',
      defaultPath: `${chatTitle.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_kb.klkb`,
      filters: [{ name: 'Kallamo KB Package', extensions: ['klkb'] }]
    });

    if (saveResult.canceled || !saveResult.filePath) {
      return { success: false, canceled: true };
    }

    event.sender.send('export-progress', { progress: 10, status: 'Gathering manual snippets...' });
    const zip = new AdmZip();

    const chatRow = db.prepare('SELECT memoryBlocks, knowledgeFiles FROM chats WHERE id = ?').get(chatId);
    let manualBlocks = [];
    if (chatRow && chatRow.memoryBlocks) {
      try {
        manualBlocks = JSON.parse(chatRow.memoryBlocks);
      } catch (e) {
        console.error("Error parsing chat memoryBlocks for export:", e);
      }
    }
    zip.addFile('manual_blocks.json', Buffer.from(JSON.stringify(manualBlocks, null, 2), 'utf8'));

    const editedChunks = collectEditedSearchableChunks(chatId, 'chat_kb');
    if (editedChunks.length > 0) {
      zip.addFile('searchable_chunks.json', Buffer.from(JSON.stringify(editedChunks, null, 2), 'utf8'));
    }

    if (chatRow && chatRow.knowledgeFiles) {
      try {
        const fileList = JSON.parse(chatRow.knowledgeFiles);
        const totalFiles = fileList.length;
        for (let i = 0; i < totalFiles; i++) {
          const file = fileList[i];
          if (file.internalPath && fs.existsSync(file.internalPath)) {
            const filePercent = Math.round(10 + ((i / totalFiles) * 75));
            event.sender.send('export-progress', { progress: filePercent, status: `Adding file: ${file.name}...` });
            zip.addLocalFile(file.internalPath, 'files');
          }
        }
      } catch (err) {
        console.error("Error reading chat files for export:", err);
      }
    }

    event.sender.send('export-progress', { progress: 90, status: 'Writing zip archive...' });
    zip.writeZip(saveResult.filePath);

    event.sender.send('export-progress', { progress: 100, status: 'Export completed successfully!' });
    return { success: true };
  } catch (e) {
    console.error("Error exporting chat KB:", e);
    throw e;
  }
});

ipcMain.handle('import-chat-knowledge-base', async (event, { chatId }) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const openResult = await dialog.showOpenDialog(win, {
      title: 'Import Workspace Knowledge Base',
      filters: [{ name: 'Kallamo KB Package', extensions: ['klkb'] }],
      properties: ['openFile']
    });

    if (openResult.canceled || openResult.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const filePath = openResult.filePaths[0];
    event.sender.send('import-progress', { progress: 10, status: 'Reading KB package archive...' });
    const zip = new AdmZip(filePath);

    const chatKbDir = path.join(chatsDir, chatId, 'KnowledgeBase');
    if (!fs.existsSync(chatKbDir)) {
      fs.mkdirSync(chatKbDir, { recursive: true });
    }
    const chatFilesDir = path.join(chatsDir, chatId, 'Files');
    if (!fs.existsSync(chatFilesDir)) {
      fs.mkdirSync(chatFilesDir, { recursive: true });
    }

    const chatRow = db.prepare('SELECT memoryBlocks, knowledgeFiles FROM chats WHERE id = ?').get(chatId);
    const currentFiles = chatRow?.knowledgeFiles ? JSON.parse(chatRow.knowledgeFiles) : [];
    const currentBlocks = chatRow?.memoryBlocks ? JSON.parse(chatRow.memoryBlocks) : [];

    const filesEntries = zip.getEntries().filter(entry => entry.entryName.startsWith('files/') && !entry.isDirectory);
    const manualBlocksEntry = zip.getEntry('manual_blocks.json');
    const renameMap = {};

    event.sender.send('import-progress', { progress: 20, status: 'Extracting files...' });

    const totalFiles = filesEntries.length;
    for (let i = 0; i < totalFiles; i++) {
      const entry = filesEntries[i];
      let importFileName = path.basename(entry.entryName);
      let baseName = path.basename(importFileName, path.extname(importFileName));
      let ext = path.extname(importFileName);

      let fileCollision = currentFiles.some(f => f.name.toLowerCase() === importFileName.toLowerCase());
      while (fileCollision) {
        baseName = `${baseName}_Imported`;
        importFileName = `${baseName}${ext}`;
        fileCollision = currentFiles.some(f => f.name.toLowerCase() === importFileName.toLowerCase());
      }

      renameMap[path.basename(entry.entryName)] = importFileName;

      const destPath = path.join(chatKbDir, importFileName);
      const filesDestPath = path.join(chatFilesDir, importFileName);

      const contentBuffer = entry.getData();
      fs.writeFileSync(destPath, contentBuffer);
      fs.writeFileSync(filesDestPath, contentBuffer);

      const filePercent = Math.round(20 + ((i / totalFiles) * 50));
      event.sender.send('import-progress', { progress: filePercent, status: `Extracting ${importFileName}...` });

      currentFiles.push({
        name: importFileName,
        originalPath: '',
        internalPath: destPath,
        size: contentBuffer.length,
        strategy: 'full_context'
      });
    }

    if (manualBlocksEntry) {
      event.sender.send('import-progress', { progress: 70, status: 'Extracting custom snippets...' });
      const manualBlocksText = zip.readAsText(manualBlocksEntry);
      const manualBlocks = JSON.parse(manualBlocksText);

      const totalBlocks = manualBlocks.length;
      for (let i = 0; i < totalBlocks; i++) {
        const block = manualBlocks[i];
        const blockPercent = Math.round(70 + ((i / totalBlocks) * 20));
        event.sender.send('import-progress', { progress: blockPercent, status: `Vectorizing snippet: ${block.title || block.source}...` });

        const blockType = block.type || (block.id && block.id.startsWith('manual_') ? 'manual' : 'summarized');
        const newBlockId = blockType === 'summarized'
          ? `block_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`
          : `manual_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;

        let blockSource = block.title || block.source || 'Custom Memory';
        let blockCollision = currentBlocks.some(b => (b.title || b.source || '').toLowerCase() === blockSource.toLowerCase());
        while (blockCollision) {
          blockSource = `${blockSource} - Imported`;
          blockCollision = currentBlocks.some(b => (b.title || b.source || '').toLowerCase() === blockSource.toLowerCase());
        }

        const blockText = block.summary || block.text || '';
        const cleanKeywords = Array.isArray(block.keywords)
          ? block.keywords.map(k => {
            const trimmed = k.trim().toLowerCase();
            return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
          }).filter(Boolean)
          : [];

        currentBlocks.push({
          id: newBlockId,
          title: blockSource,
          summary: blockText,
          text: blockText,
          type: blockType,
          messages: block.messages || [],
          profiles: block.profiles || [],
          strategy: block.strategy || 'rag_search',
          keywords: cleanKeywords,
          timestamp: Date.now()
        });

        const vectors = await vectorizeChunks([blockText], blockSource, null, cleanKeywords);
        const chunk = vectors[0] || null;
        if (chunk) {
          chunk.id = newBlockId;
          chunk.keywords = cleanKeywords;
          insertChunksToDb(chatId, 'chat_memory', [chunk]);
        }
      }
    }

    const searchableEntry = zip.getEntry('searchable_chunks.json');
    if (searchableEntry) {
      event.sender.send('import-progress', { progress: 90, status: 'Restoring edited searchable chunks...' });
      try {
        const sidecar = JSON.parse(zip.readAsText(searchableEntry));
        await restoreSearchableChunks(chatId, 'chat_kb', sidecar, renameMap, currentFiles);
      } catch (err) {
        console.error("Error restoring searchable chunks during chat KB import:", err);
      }
    }

    event.sender.send('import-progress', { progress: 95, status: 'Finalizing database configurations...' });

    const update = db.prepare('UPDATE chats SET knowledgeFiles = ?, memoryBlocks = ? WHERE id = ?');
    update.run(JSON.stringify(currentFiles), JSON.stringify(currentBlocks), chatId);

    event.sender.send('import-progress', { progress: 100, status: 'Knowledge Base imported successfully!' });

    if (currentFiles.length > 0) {
      indexChatKnowledgeBase(event.sender, chatId, currentFiles).catch(e => {
        console.error("Background chat indexing error during KB import:", e);
      });
    }

    return { success: true };
  } catch (e) {
    console.error("Error importing chat KB:", e);
    throw e;
  }
});

// --- KNOWLEDGE BASE FILES IPC HANDLERS ---
ipcMain.handle('upload-kb-file', async (event, { profileId, name, path: filePath, size }) => {
  try {
    const profileKbDir = path.join(profilesDir, profileId, 'KnowledgeBase');
    if (!fs.existsSync(profileKbDir)) {
      fs.mkdirSync(profileKbDir, { recursive: true });
    }

    const destPath = path.join(profileKbDir, name);
    if (filePath && fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, destPath);
    } else {
      throw new Error(`File path not found: ${filePath}`);
    }

    return {
      name,
      originalPath: filePath,
      internalPath: destPath,
      size
    };
  } catch (e) {
    console.error("Error uploading knowledge file:", e);
    throw e;
  }
});

ipcMain.handle('delete-kb-file', async (event, { profileId, fileName }) => {
  try {
    const filePath = path.join(profilesDir, profileId, 'KnowledgeBase', fileName);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }

    deleteChunksFromDb(profileId, 'profile_kb', fileName);

    const profile = db.prepare('SELECT knowledgeFiles FROM writing_profiles WHERE id = ?').get(profileId);
    if (profile && profile.knowledgeFiles) {
      let knowledgeFiles = [];
      try {
        knowledgeFiles = typeof profile.knowledgeFiles === 'string'
          ? JSON.parse(profile.knowledgeFiles)
          : (profile.knowledgeFiles || []);
      } catch (err) { }
      const updatedFiles = knowledgeFiles.filter(f => f.name !== fileName);
      db.prepare('UPDATE writing_profiles SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(updatedFiles), profileId);
    }

    db.deleteConstantSnippetByTitle(profileId, fileName, 'profile');

    return { success: true };
  } catch (e) {
    console.error("Error deleting knowledge file:", e);
    throw e;
  }
});

ipcMain.handle('count-tokens', async (event, texts) => {
  try {
    if (Array.isArray(texts)) return texts.map(t => countTokens(t || ''));
    return countTokens(texts || '');
  } catch (e) {
    return Array.isArray(texts) ? texts.map(() => 0) : 0;
  }
});

ipcMain.handle('get-profile-kb-blocks', async (event, { profileId }) => {
  try {
    const loadedKbData = [];

    const chunks = db.prepare('SELECT id, source, text, vector, createdAt, tokenCount, enabled, manuallyEdited FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?').all(profileId, 'profile_kb');
    chunks.forEach((v) => {
      let cleanText = v.text || '';
      if (cleanText.startsWith('Document:') && cleanText.includes('\nContent: ')) {
        cleanText = cleanText.substring(cleanText.indexOf('\nContent: ') + 10);
      }

      let blockType = 'rag';
      if (v.id && (v.id.startsWith('mem_') || v.id.startsWith('manual_'))) {
        blockType = 'manual';
      }

      let keywords = [];
      const tagsMatch = v.text ? v.text.match(/Tags: (.*)\n/) : null;
      if (tagsMatch && tagsMatch[1]) {
        keywords = tagsMatch[1].split(',').map(k => k.trim());
      }

      loadedKbData.push({
        id: v.id,
        type: blockType,
        source: v.source,
        text: cleanText,
        tokenCount: v.tokenCount || countTokens(v.text),
        enabled: v.enabled !== 0,
        manuallyEdited: v.manuallyEdited === 1,
        rawItem: {
          id: v.id,
          source: v.source,
          text: v.text,
          vector: JSON.parse(v.vector || '[]'),
          createdAt: v.createdAt,
          keywords: keywords,
          manuallyEdited: v.manuallyEdited === 1
        }
      });
    });

    const profileRow = db.prepare('SELECT knowledgeFiles FROM writing_profiles WHERE id = ?').get(profileId);
    if (profileRow && profileRow.knowledgeFiles) {
      try {
        const files = JSON.parse(profileRow.knowledgeFiles);

        for (let idx = 0; idx < files.length; idx++) {
          const file = files[idx];
          const isConstant = !file.strategy || file.strategy === 'constant' || file.strategy === 'full_context';
          if (isConstant) {
            const dbRows = db.prepare('SELECT id FROM knowledge_chunks WHERE ownerId = ? AND source = ?').all(profileId, file.name);
            if (dbRows.length > 0) {
              db.transaction(() => {
                const deleteChunk = db.prepare('DELETE FROM knowledge_chunks WHERE id = ?');
                for (const r of dbRows) {
                  deleteChunk.run(r.id);
                }
              })();
            }

            let content = '';
            if (file.internalPath && fs.existsSync(file.internalPath)) {
              try {
                const ext = path.extname(file.name).toLowerCase();
                if (ext === '.txt' || ext === '.md' || ext === '.json' || ext === '.csv') {
                  content = fs.readFileSync(file.internalPath, 'utf8');
                } else {
                  content = await extractTextFromFile(file.internalPath);
                }
              } catch (e) {
                console.error("Error reading constant file fallback:", e);
              }
            }

            loadedKbData.push({
              id: `const_${Date.now()}_${idx}`,
              type: 'constant',
              source: file.name,
              text: content || '',
              tokenCount: countTokens(content || ''),
              enabled: file.enabled !== false,
              rawItem: file
            });
          }
        }

        const manualConstants = db.getConstantSnippets(profileId);
        for (const mc of manualConstants) {
          const dbRows = db.prepare('SELECT id FROM knowledge_chunks WHERE ownerId = ? AND id = ?').all(profileId, mc.id);
          if (dbRows.length > 0) {
            db.transaction(() => {
              const deleteChunk = db.prepare('DELETE FROM knowledge_chunks WHERE id = ?');
              for (const r of dbRows) {
                deleteChunk.run(r.id);
              }
            })();
          }

          loadedKbData.push({
            id: mc.id,
            type: 'manual',
            source: mc.title || 'Custom Memory',
            text: mc.content || '',
            strategy: 'constant',
            keywords: mc.keywords || [],
            tokenCount: countTokens(mc.content || ''),
            enabled: mc.enabled !== false,
            rawItem: {
              id: mc.id,
              source: mc.title || 'Custom Memory',
              text: mc.content || '',
              strategy: 'constant',
              keywords: mc.keywords || []
            }
          });
        }
      } catch (e) {
        console.error("Error parsing profile knowledgeFiles:", e);
      }
    }

    for (const b of loadedKbData) {
      if (b.tokenCount == null) {
        b.tokenCount = countTokens(b.text || '');
      }
    }

    return loadedKbData;
  } catch (e) {
    console.error("Error getting profile KB blocks:", e);
    throw e;
  }
});

ipcMain.handle('save-profile-kb-blocks', async (event, { profileId, blocks }) => {
  try {
    const kbDir = path.join(profilesDir, profileId, 'KnowledgeBase');
    if (!fs.existsSync(kbDir)) {
      fs.mkdirSync(kbDir, { recursive: true });
    }

    const isConstantSnippet = (b) => b.type === 'manual' && (b.strategy === 'constant' || b.rawItem?.strategy === 'constant');

    const manualSnippets = blocks.filter(item => isConstantSnippet(item)).map(b => ({
      id: b.id,
      title: b.source,
      content: b.text,
      keywords: b.keywords || [],
      enabled: b.enabled !== false
    }));
    db.replaceConstantSnippets(profileId, manualSnippets, 'profile');

    const activeBlockIds = new Set(blocks.filter(b => b.type === 'rag' || (b.type === 'manual' && !isConstantSnippet(b))).map(b => b.id));
    const existingDbChunks = db.prepare('SELECT id FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?').all(profileId, 'profile_kb');

    db.transaction(() => {
      const deleteChunk = db.prepare('DELETE FROM knowledge_chunks WHERE id = ?');
      for (const row of existingDbChunks) {
        if (!activeBlockIds.has(row.id)) {
          deleteChunk.run(row.id);
        }
      }

      const insertChunk = db.prepare(`
        INSERT OR REPLACE INTO knowledge_chunks (id, ownerId, ownerType, source, text, vector, createdAt, tokenCount, enabled, manuallyEdited)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const b of blocks) {
        if (b.type === 'rag' || (b.type === 'manual' && !isConstantSnippet(b))) {
          const chunk = b.rawItem;
          if (chunk && chunk.vector) {
            const textToStore = chunk.text || `Document: ${b.source}\nContent: ${b.text}`;
            const manuallyEdited = (b.manuallyEdited || chunk.manuallyEdited) ? 1 : 0;
            insertChunk.run(
              b.id,
              profileId,
              'profile_kb',
              b.source,
              textToStore,
              JSON.stringify(chunk.vector),
              chunk.createdAt || Date.now(),
              countTokens(textToStore),
              b.enabled === false ? 0 : 1,
              manuallyEdited
            );
          }
        }
      }
    })();

    const activeSources = new Set(blocks.map(b => b.source));
    const profileRow = db.prepare('SELECT knowledgeFiles FROM writing_profiles WHERE id = ?').get(profileId);
    if (profileRow && profileRow.knowledgeFiles) {
      let knowledgeFiles = JSON.parse(profileRow.knowledgeFiles);
      const originalLen = knowledgeFiles.length;

      const updatedFiles = [];
      for (const file of knowledgeFiles) {
        if (activeSources.has(file.name)) {
          updatedFiles.push(file);
        } else {
          const filePath = path.join(kbDir, file.name);
          if (fs.existsSync(filePath)) {
            try { fs.unlinkSync(filePath); } catch (e) { console.error(e); }
          }
        }
      }

      if (updatedFiles.length !== originalLen) {
        db.prepare('UPDATE writing_profiles SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(updatedFiles), profileId);
      }
    }

    return { success: true };
  } catch (e) {
    console.error("Error saving KB blocks to disk:", e);
    throw e;
  }
});

ipcMain.handle('toggle-kb-block-enabled', async (event, { profileId, block, enabled }) => {
  try {
    const val = enabled ? 1 : 0;
    const isConstantSnippet = block.type === 'manual'
      && (block.strategy === 'constant' || block.rawItem?.strategy === 'constant');

    if (block.type === 'rag_file') {
      db.prepare('UPDATE knowledge_chunks SET enabled = ? WHERE ownerId = ? AND ownerType = ? AND source = ?')
        .run(val, profileId, 'profile_kb', block.source);
    } else if (isConstantSnippet) {
      db.prepare('UPDATE constant_memory SET enabled = ? WHERE ownerId = ? AND id = ?')
        .run(val, profileId, block.id);
    } else if (block.type === 'manual' || block.type === 'rag') {
      db.prepare('UPDATE knowledge_chunks SET enabled = ? WHERE ownerId = ? AND id = ?')
        .run(val, profileId, block.id);
    } else if (block.type === 'constant') {
      const row = db.prepare('SELECT knowledgeFiles FROM writing_profiles WHERE id = ?').get(profileId);
      if (row && row.knowledgeFiles) {
        const files = JSON.parse(row.knowledgeFiles);
        const target = files.find(f => f.name === block.source);
        if (target) {
          target.enabled = enabled;
          db.prepare('UPDATE writing_profiles SET knowledgeFiles = ? WHERE id = ?')
            .run(JSON.stringify(files), profileId);
        }
      }
    }

    return { success: true };
  } catch (e) {
    console.error("Error toggling KB block enabled state:", e);
    throw e;
  }
});

ipcMain.handle('toggle-chat-kb-block-enabled', async (event, { chatId, block, enabled }) => {
  try {
    const val = enabled ? 1 : 0;
    const isConstantSnippet = (block.type === 'snippet' || block.type === 'manual')
      && (block.strategy === 'constant' || block.rawItem?.strategy === 'constant');

    if (block.type === 'rag_file') {
      db.prepare('UPDATE knowledge_chunks SET enabled = ? WHERE ownerId = ? AND ownerType = ? AND source = ?')
        .run(val, chatId, 'chat_kb', block.source);
    } else if (block.type === 'constant') {
      const row = db.prepare('SELECT knowledgeFiles FROM chats WHERE id = ?').get(chatId);
      if (row && row.knowledgeFiles) {
        const files = JSON.parse(row.knowledgeFiles);
        const target = files.find(f => f.name === block.source);
        if (target) {
          target.enabled = enabled;
          db.prepare('UPDATE chats SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(files), chatId);
        }
      }
    } else if (block.type === 'snippet' || block.type === 'manual') {
      // Persist the flag on the memoryBlocks JSON entry (drives constant injection + UI state)
      const row = db.prepare('SELECT memoryBlocks FROM chats WHERE id = ?').get(chatId);
      if (row && row.memoryBlocks) {
        const memoryBlocks = JSON.parse(row.memoryBlocks);
        const target = memoryBlocks.find(b => b.id === block.id);
        if (target) {
          target.enabled = enabled;
          db.prepare('UPDATE chats SET memoryBlocks = ? WHERE id = ?').run(JSON.stringify(memoryBlocks), chatId);
        }
      }
      // Searchable snippets are also a vector row (chat_memory), gate retrieval too
      if (!isConstantSnippet) {
        db.prepare('UPDATE knowledge_chunks SET enabled = ? WHERE ownerId = ? AND id = ?')
          .run(val, chatId, block.id);
      }
    }

    return { success: true };
  } catch (e) {
    console.error("Error toggling chat KB block enabled state:", e);
    throw e;
  }
});

ipcMain.handle('vectorize-kb-chunk', async (event, { text, source, keywords }) => {
  try {
    const cleanKeywords = Array.isArray(keywords)
      ? keywords.map(k => {
        const trimmed = k.trim().toLowerCase();
        return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
      }).filter(Boolean)
      : [];
    const vectors = await vectorizeChunks([text], source, null, cleanKeywords);
    const chunk = vectors[0] || null;
    if (chunk) {
      chunk.keywords = cleanKeywords;
    }
    return chunk;
  } catch (e) {
    console.error("Error vectorizing single chunk:", e);
    throw e;
  }
});

ipcMain.handle('add-profile-constant-file', async (event, { profileId, name, path: filePath, size }) => {
  try {
    const kbDir = path.join(profilesDir, profileId, 'KnowledgeBase');
    if (!fs.existsSync(kbDir)) {
      fs.mkdirSync(kbDir, { recursive: true });
    }

    const destPath = path.join(kbDir, name);
    if (filePath && fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, destPath);
    } else {
      throw new Error(`File path not found: ${filePath}`);
    }

    const text = await extractTextFromFile(destPath);
    if (!text || text.trim().length === 0) {
      throw new Error("File is empty or could not be read.");
    }

    const newRawItem = { name: name, content: text.trim() };

    const profileRow = db.prepare('SELECT knowledgeFiles FROM writing_profiles WHERE id = ?').get(profileId);
    let knowledgeFiles = [];
    if (profileRow && profileRow.knowledgeFiles) {
      knowledgeFiles = JSON.parse(profileRow.knowledgeFiles);
    }
    const fileInfo = {
      name,
      internalPath: destPath,
      size,
      strategy: 'full_context'
    };
    if (!knowledgeFiles.some(f => f.name === name)) {
      knowledgeFiles.push(fileInfo);
      db.prepare('UPDATE writing_profiles SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(knowledgeFiles), profileId);
    }

    return {
      id: `const_${Date.now()}`,
      type: 'constant',
      source: name,
      text: text.trim(),
      rawItem: newRawItem
    };
  } catch (e) {
    console.error("Error adding constant file:", e);
    throw e;
  }
});

ipcMain.handle('add-profile-searchable-file', async (event, { profileId, name, path: filePath, size }) => {
  try {
    const kbDir = path.join(profilesDir, profileId, 'KnowledgeBase');
    if (!fs.existsSync(kbDir)) {
      fs.mkdirSync(kbDir, { recursive: true });
    }

    const destPath = path.join(kbDir, name);
    if (filePath && fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, destPath);
    } else {
      throw new Error(`File path not found: ${filePath}`);
    }

    const text = await extractTextFromFile(destPath);
    if (!text || text.trim().length === 0) {
      throw new Error("File is empty or could not be read.");
    }

    let chunkSize = 500;
    try {
      const rowAdvanced = db.prepare("SELECT value FROM settings WHERE key = 'advanced'").get();
      if (rowAdvanced) {
        const advanced = JSON.parse(rowAdvanced.value);
        chunkSize = parseInt(advanced.chunkSize, 10) || 500;
      }
    } catch (e) { }

    const chunks = chunkText(text, chunkSize);

    const fileVectors = await vectorizeChunks(chunks, name, (curr, tot) => {
      if (event && event.sender) {
        event.sender.send('vectorization-progress', {
          type: 'profile',
          id: profileId,
          status: 'indexing',
          fileName: name,
          current: curr,
          total: tot
        });
      }
    });

    deleteChunksFromDb(profileId, 'profile_kb', name);
    insertChunksToDb(profileId, 'profile_kb', fileVectors);

    if (event && event.sender) {
      event.sender.send('vectorization-progress', {
        type: 'profile',
        id: profileId,
        status: 'completed'
      });
    }

    const profileRow = db.prepare('SELECT knowledgeFiles FROM writing_profiles WHERE id = ?').get(profileId);
    let knowledgeFiles = [];
    if (profileRow && profileRow.knowledgeFiles) {
      knowledgeFiles = JSON.parse(profileRow.knowledgeFiles);
    }
    const fileInfo = {
      name,
      internalPath: destPath,
      size,
      strategy: 'rag_search'
    };
    if (!knowledgeFiles.some(f => f.name === name)) {
      knowledgeFiles.push(fileInfo);
      db.prepare('UPDATE writing_profiles SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(knowledgeFiles), profileId);
    }

    const blocks = fileVectors.map((v, idx) => {
      let cleanText = v.text || '';
      if (cleanText.startsWith('Document:') && cleanText.includes('\nContent: ')) {
        cleanText = cleanText.substring(cleanText.indexOf('\nContent: ') + 10);
      }
      return {
        id: v.id || `vec_new_${Date.now()}_${idx}`,
        type: 'rag',
        source: v.source,
        text: cleanText,
        rawItem: v
      };
    });

    return { blocks };
  } catch (e) {
    console.error("Error adding searchable file:", e);
    throw e;
  }
});

// --- WRITING DESK: DOCUMENTS & FOLDERS ---

ipcMain.handle('get-writing-tree', async (event, { workspaceId }) => {
  try {
    const folders = db.prepare('SELECT * FROM folders WHERE workspaceId = ? ORDER BY position ASC, name COLLATE NOCASE').all(workspaceId);
    const documents = db.prepare(`
      SELECT d.id, d.workspaceId, d.folderId, d.title, d.position, d.updatedAt, t.item_id AS inWorldItemId,
        CASE WHEN t.document_id IS NULL THEN 0 ELSE 1 END AS inWorld
      FROM documents d LEFT JOIN in_world_texts t ON t.document_id = d.id
      WHERE d.workspaceId = ? ORDER BY d.position ASC, d.title COLLATE NOCASE
    `).all(workspaceId);
    return { folders, documents };
  } catch (e) {
    console.error('[Writing Desk] Error loading tree:', e);
    return { folders: [], documents: [] };
  }
});

ipcMain.handle('get-document', async (event, { id }) => {
  try {
    return db.prepare('SELECT * FROM documents WHERE id = ?').get(id) || null;
  } catch (e) {
    console.error('[Writing Desk] Error loading document:', e);
    return null;
  }
});

function nextPosition(workspaceId, type, parentId) {
  const col = type === 'folder' ? 'parentId' : 'folderId';
  const table = type === 'folder' ? 'folders' : 'documents';
  const row = db.prepare(`SELECT MAX(position) AS m FROM ${table} WHERE workspaceId = ? AND ${col} IS ?`).get(workspaceId, parentId || null);
  return (row && row.m != null ? row.m : -1) + 1;
}

function insertFolder({ workspaceId, name, parentId = null }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  const position = nextPosition(workspaceId, 'folder', parentId);
  db.prepare('INSERT INTO folders (id, workspaceId, name, parentId, position, createdAt, last_modified) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, workspaceId, name || 'New folder', parentId || null, position, now, now);
  return { id, workspaceId, name: name || 'New folder', parentId: parentId || null, position, createdAt: now };
}

ipcMain.handle('create-folder', async (event, { workspaceId, name, parentId }) => insertFolder({ workspaceId, name, parentId }));

ipcMain.handle('reorder-writing-items', async (event, { updates }) => {
  try {
    const upDoc = db.prepare('UPDATE documents SET folderId = ?, position = ?, last_modified = ? WHERE id = ?');
    const upFolder = db.prepare('UPDATE folders SET parentId = ?, position = ?, last_modified = ? WHERE id = ?');
    const now = Date.now();
    const tx = db.transaction((items) => {
      for (const u of items) {
        if (u.type === 'folder') upFolder.run(u.parentId || null, u.position, now, u.id);
        else upDoc.run(u.parentId || null, u.position, now, u.id);
      }
    });
    tx(updates || []);
    return { success: true };
  } catch (e) {
    console.error('[Writing Desk] Reorder failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('rename-folder', async (event, { id, name }) => {
  db.prepare('UPDATE folders SET name = ?, last_modified = ? WHERE id = ?').run(name, Date.now(), id);
  return { success: true };
});

ipcMain.handle('move-folder', async (event, { id, parentId }) => {
  const row = db.prepare('SELECT workspaceId FROM folders WHERE id = ?').get(id);
  const position = row ? nextPosition(row.workspaceId, 'folder', parentId) : 0;
  db.prepare('UPDATE folders SET parentId = ?, position = ?, last_modified = ? WHERE id = ?').run(parentId || null, position, Date.now(), id);
  return { success: true };
});

ipcMain.handle('delete-folder', async (event, { id }) => {
  try {
    purgeFolder(db, id);
    return { success: true };
  } catch (e) {
    console.error('[Writing Desk] Error deleting folder:', e);
    return { success: false, error: e.message };
  }
});

// Page geometry + typography columns a new document can inherit from its workspace
// defaults. Anything omitted falls back to the column DEFAULT in the schema.
const PAGE_COLUMNS = [
  'sheetColor', 'defaultFont', 'pageSize', 'orientation', 'pageWidth', 'pageHeight',
  'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'defaultFontSize', 'lineHeight', 'paragraphSpacing', 'textAlign', 'firstLineIndent', 'wordGoal'
];

function insertDocumentWithDefaults({ workspaceId, folderId, title, content, defaults }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  const cols = ['id', 'workspaceId', 'folderId', 'title', 'content', 'position', 'createdAt', 'updatedAt', 'last_modified'];
  const vals = [id, workspaceId, folderId || null, title, content, nextPosition(workspaceId, 'document', folderId), now, now, now];
  if (defaults && typeof defaults === 'object') {
    for (const c of PAGE_COLUMNS) {
      if (defaults[c] !== undefined && defaults[c] !== null) {
        cols.push(c);
        vals.push(defaults[c]);
      }
    }
  }
  const placeholders = cols.map(() => '?').join(', ');
  db.prepare(`INSERT INTO documents (${cols.join(', ')}) VALUES (${placeholders})`).run(...vals);
  return db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
}

ipcMain.handle('create-document', async (event, { workspaceId, folderId, title, content, defaults }) => {
  const docContent = content || JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] });
  return insertDocumentWithDefaults({ workspaceId, folderId, title: title || 'Untitled', content: docContent, defaults });
});

// --- IN-WORLD TEXTS: documents written inside the story, held by an item ---

ipcMain.handle('get-in-world-text', async (event, { documentId } = {}) => {
  try { return { success: true, text: inWorldTexts.getInWorldText(db, documentId) }; }
  catch (e) { return { success: false, error: e.message }; }
});

ipcMain.handle('set-in-world-text', async (event, { documentId, itemId = null, authorId = null } = {}) => {
  try {
    const text = inWorldTexts.setInWorldText(db, { documentId, itemId, authorId });
    event.sender.send('in-world-texts-changed', { workspaceId: text.workspaceId });
    return { success: true, text };
  } catch (e) { return { success: false, error: e.message }; }
});

ipcMain.handle('clear-in-world-text', async (event, { documentId } = {}) => {
  try {
    const before = inWorldTexts.getInWorldText(db, documentId);
    inWorldTexts.clearInWorldText(db, documentId);
    if (before) event.sender.send('in-world-texts-changed', { workspaceId: before.workspaceId });
    return { success: true };
  } catch (e) { return { success: false, error: e.message }; }
});

ipcMain.handle('list-item-texts', async (event, { workspaceId, itemId } = {}) => {
  try { return { success: true, pages: inWorldTexts.listItemTexts(db, workspaceId, itemId) }; }
  catch (e) { return { success: false, error: e.message }; }
});

ipcMain.handle('move-item-text', async (event, { documentId, direction } = {}) => {
  try { return { success: true, pages: inWorldTexts.moveItemText(db, documentId, Number(direction) < 0 ? -1 : 1) }; }
  catch (e) { return { success: false, error: e.message }; }
});

// A new page for an item, in the shared texts folder, ready to write in the Writing Desk.
ipcMain.handle('create-item-text', async (event, { workspaceId, itemId, title, defaults } = {}) => {
  try {
    const doc = db.transaction(() => {
      const folder = inWorldTexts.itemTextFolder(db, workspaceId, itemId, insertFolder);
      const created = insertDocumentWithDefaults({
        workspaceId, folderId: folder.id, title: title || 'Untitled page',
        content: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] }), defaults
      });
      inWorldTexts.setInWorldText(db, { documentId: created.id, itemId });
      return created;
    })();
    event.sender.send('in-world-texts-changed', { workspaceId });
    return { success: true, document: doc, folderId: doc.folderId };
  } catch (e) { return { success: false, error: e.message }; }
});

ipcMain.handle('rename-document', async (event, { id, title }) => {
  db.prepare('UPDATE documents SET title = ?, last_modified = ? WHERE id = ?').run(title, Date.now(), id);
  return { success: true };
});

ipcMain.handle('move-document', async (event, { id, folderId }) => {
  const row = db.prepare('SELECT workspaceId FROM documents WHERE id = ?').get(id);
  const position = row ? nextPosition(row.workspaceId, 'document', folderId) : 0;
  db.prepare('UPDATE documents SET folderId = ?, position = ?, last_modified = ? WHERE id = ?').run(folderId || null, position, Date.now(), id);
  return { success: true };
});

ipcMain.handle('delete-document', async (event, { id }) => {
  try {
    purgeDocuments(db, [id]);
    return { success: true };
  } catch (e) {
    console.error('[Writing Desk] Error deleting document:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('save-document-content', async (event, { id, content }) => {
  const now = Date.now();
  // Only a real content change invalidates the index; idempotent saves happen on load and page switch.
  const row = db.prepare('SELECT content FROM documents WHERE id = ?').get(id);
  const changed = !row || row.content !== content;
  if (changed) {
    db.prepare('UPDATE documents SET content = ?, updatedAt = ?, vectorized = 0, last_modified = ? WHERE id = ?')
      .run(content, now, now, id);
  } else {
    db.prepare('UPDATE documents SET updatedAt = ?, last_modified = ? WHERE id = ?')
      .run(now, now, id);
  }
  return { success: true, updatedAt: now };
});

ipcMain.handle('save-document-sheet', async (event, { id, sheetColor, defaultFont, sheetWidth }) => {
  db.prepare('UPDATE documents SET sheetColor = ?, defaultFont = ?, sheetWidth = ?, last_modified = ? WHERE id = ?')
    .run(sheetColor || null, defaultFont || null, sheetWidth ?? 720, Date.now(), id);
  return { success: true };
});

// Partial update of page geometry / typography columns. Only whitelisted keys present in
// `page` are written, so the editor can persist a single changed control at a time.
ipcMain.handle('save-document-page', async (event, { id, page }) => {
  if (!page || typeof page !== 'object') return { success: false };
  const keys = Object.keys(page).filter(k => PAGE_COLUMNS.includes(k));
  if (keys.length === 0) return { success: true };
  const setClause = keys.map(k => `${k} = ?`).join(', ');
  const vals = keys.map(k => page[k]);
  db.prepare(`UPDATE documents SET ${setClause}, last_modified = ? WHERE id = ?`).run(...vals, Date.now(), id);
  return { success: true };
});

// --- WRITING DESK: INVOCATIONS ---

// One invocation at a time. Main owns the flag so the renderer can't double-dispatch across tab switches.
let wdInFlight = null;

function broadcast(channel, payload) {
  const wins = BrowserWindow.getAllWindows();
  if (wins.length > 0) wins[0].webContents.send(channel, payload);
}

// Writing Desk results store their token and retrieval readout as JSON.
function withDebug(row) {
  if (!row.debug) return row;
  try { return { ...row, debug: JSON.parse(row.debug) }; } catch { return { ...row, debug: null }; }
}

// Detached: returns an invocationId, emits 'wd-invocation-complete', persists to pending_suggestions.
ipcMain.handle('invoke-writing-desk', async (event, payload) => {
  if (wdInFlight) {
    return { error: 'An AI suggestion is already in progress. Resolve it before starting another.' };
  }
  const invocationId = `wdi_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  wdInFlight = invocationId;

  const { runWritingDeskInvocation } = require('./writing-desk-invocation');

  (async () => {
    try {
      const result = await runWritingDeskInvocation(payload);
      const id = `psug_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      db.prepare(`
        INSERT INTO pending_suggestions
          (id, documentId, workspaceId, channel, fromPos, toPos, originalText, proposedText, profileId, intermediatePrompt, status, createdAt, last_modified, debug)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, payload.documentId, payload.workspaceId, result.channel,
        result.fromPos, result.toPos, payload.selection || '', result.proposedText || '',
        payload.profileId, payload.intermediatePrompt || '', result.status || 'ok',
        Date.now(), Date.now(), result.debug ? JSON.stringify(result.debug) : null
      );
      broadcast('wd-invocation-complete', {
        invocationId, suggestionId: id, documentId: payload.documentId,
        workspaceId: payload.workspaceId, channel: result.channel, status: result.status
      });
    } catch (e) {
      console.error('[Writing Desk] invocation failed:', e);
      broadcast('wd-invocation-complete', {
        invocationId, documentId: payload.documentId,
        workspaceId: payload.workspaceId, error: e.message
      });
    } finally {
      wdInFlight = null;
    }
  })();

  return { invocationId };
});

ipcMain.handle('wd-invocation-status', async () => ({ inFlight: wdInFlight }));

ipcMain.handle('get-pending-suggestion', async (event, { documentId }) => {
  const row = db.prepare(
    "SELECT * FROM pending_suggestions WHERE documentId = ? AND status != 'resolved' ORDER BY createdAt DESC LIMIT 1"
  ).get(documentId);
  return { suggestion: row ? withDebug(row) : null };
});

ipcMain.handle('resolve-pending-suggestion', async (event, { id }) => {
  db.prepare('DELETE FROM pending_suggestions WHERE id = ?').run(id);
  return { success: true };
});

// The Result channel is chosen per-invocation, but the Invoke modal defaults to the
// last channel used in this workspace. Persisted on the chat row (the workspace).
ipcMain.handle('get-wd-last-channel', async (event, { workspaceId }) => {
  const row = db.prepare('SELECT wdLastChannel FROM chats WHERE id = ?').get(workspaceId);
  return { channel: (row && row.wdLastChannel) || 'replacement' };
});

ipcMain.handle('set-wd-last-channel', async (event, { workspaceId, channel }) => {
  db.prepare('UPDATE chats SET wdLastChannel = ? WHERE id = ?').run(channel || 'replacement', workspaceId);
  return { success: true };
});

// An id that no longer exists falls back to the first active profile.
ipcMain.handle('set-chat-last-target', async (event, { chatId, targetId, thread }) => {
  writeThreadState(db, chatId, thread, { lastTargetId: targetId || null });
  return { success: true };
});

// Archive settings and reply target of one conversation. The Chat's also travel on the chat row.
ipcMain.handle('get-thread-state', async (event, { chatId, thread }) => {
  try {
    return { success: true, state: readThreadState(db, chatId, thread) };
  } catch (e) {
    console.error('Error reading conversation state:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('set-thread-state', async (event, { chatId, thread, patch }) => {
  try {
    const allowed = {};
    if (patch && 'autoSummarize' in patch) allowed.autoSummarize = patch.autoSummarize ? 1 : 0;
    if (patch && 'archiveThreshold' in patch) allowed.archiveThreshold = Math.max(1000, Math.floor(Number(patch.archiveThreshold) || 60000));
    return { success: true, state: writeThreadState(db, chatId, thread, allowed) };
  } catch (e) {
    console.error('Error saving conversation state:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-pending-suggestion-ids', async (event, { workspaceId }) => {
  const rows = db.prepare(
    "SELECT DISTINCT documentId FROM pending_suggestions WHERE workspaceId = ? AND status != 'resolved'"
  ).all(workspaceId);
  return { ids: rows.map(r => r.documentId) };
});

// --- WRITING DESK: pinned directives (always-on instructions per workspace) ---

ipcMain.handle('get-directives', async (event, { workspaceId }) => {
  const rows = db.prepare(
    'SELECT * FROM pinned_directives WHERE workspaceId = ? ORDER BY position, createdAt'
  ).all(workspaceId);
  return { directives: rows };
});

ipcMain.handle('add-directive', async (event, { workspaceId, type, text, sourceMessageId }) => {
  const id = `dir_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const max = db.prepare('SELECT MAX(position) AS m FROM pinned_directives WHERE workspaceId = ?').get(workspaceId);
  const position = (max && max.m != null ? max.m : -1) + 1;
  db.prepare(`
    INSERT INTO pinned_directives (id, workspaceId, type, text, sourceMessageId, position, createdAt, last_modified)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, workspaceId, type || 'typed', text, sourceMessageId || null, position, Date.now(), Date.now());
  return { id };
});

ipcMain.handle('update-directive', async (event, { id, text }) => {
  db.prepare('UPDATE pinned_directives SET text = ?, last_modified = ? WHERE id = ?').run(text, Date.now(), id);
  return { success: true };
});

// --- Per-chapter review notes (Writing Desk right rail) ---
ipcMain.handle('get-document-notes', (event, { documentId }) => {
  const notes = db.prepare(
    "SELECT * FROM document_notes WHERE documentId = ? ORDER BY (status = 'resolved'), createdAt DESC"
  ).all(documentId);
  return { notes: notes.map(withDebug) };
});

ipcMain.handle('create-document-note', (event, { documentId, workspaceId, body, excerpt, source, profileId, instruction, debug }) => {
  const id = `note_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(`
    INSERT INTO document_notes (id, documentId, workspaceId, body, excerpt, status, source, profileId, instruction, createdAt, resolvedAt, debug)
    VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, NULL, ?)
  `).run(id, documentId, workspaceId, body, excerpt || null, source || 'manual', profileId || null, instruction || null, Date.now(), debug ? JSON.stringify(debug) : null);
  return { id };
});

ipcMain.handle('update-document-note', (event, { id, body, status }) => {
  if (typeof body === 'string') db.prepare('UPDATE document_notes SET body = ? WHERE id = ?').run(body, id);
  if (status) db.prepare('UPDATE document_notes SET status = ?, resolvedAt = ? WHERE id = ?').run(status, status === 'resolved' ? Date.now() : null, id);
  return { success: true };
});

ipcMain.handle('delete-document-note', (event, { id }) => {
  db.prepare('DELETE FROM document_notes WHERE id = ?').run(id);
  return { success: true };
});

// --- Per-chapter Analyze history (Writing Desk right rail) ---
ipcMain.handle('get-document-analyses', (event, { documentId }) => {
  const analyses = db.prepare('SELECT * FROM document_analyses WHERE documentId = ? ORDER BY createdAt DESC').all(documentId);
  return { analyses: analyses.map(withDebug) };
});

ipcMain.handle('create-document-analysis', (event, { documentId, workspaceId, body, excerpt, profileId, instruction, status, debug }) => {
  const id = `anl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(`
    INSERT INTO document_analyses (id, documentId, workspaceId, body, excerpt, profileId, instruction, status, debug, notedAt, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `).run(id, documentId, workspaceId, body, excerpt || null, profileId || null, instruction || null, status || 'ok', debug ? JSON.stringify(debug) : null, Date.now());
  return { id };
});

ipcMain.handle('mark-document-analysis-noted', (event, { id }) => {
  db.prepare('UPDATE document_analyses SET notedAt = ? WHERE id = ?').run(Date.now(), id);
  return { success: true };
});

ipcMain.handle('delete-document-analysis', (event, { id }) => {
  db.prepare('DELETE FROM document_analyses WHERE id = ?').run(id);
  return { success: true };
});

// A chapter's memory update outlives the Desk view that started it, so the run is tracked here
// and its end is announced to the window, whichever view is open.
const documentIndexing = new Map();

async function runDocumentIndexing(event, documentId, kind, run) {
  if (documentIndexing.has(documentId)) return { success: false, error: 'This chapter is already being updated.' };
  const title = db.prepare('SELECT title FROM documents WHERE id = ?').get(documentId)?.title || '';
  const send = (channel, data) => { try { if (!event.sender.isDestroyed()) event.sender.send(channel, { documentId, kind, ...data }); } catch (e) {} };
  documentIndexing.set(documentId, { kind, phase: null, done: 0, total: 0 });
  try {
    const res = await run(progress => {
      documentIndexing.set(documentId, { kind, ...progress });
      send('vectorize-document-progress', progress);
    });
    send('vectorize-document-done', { title, success: true });
    return { success: true, ...res };
  } catch (e) {
    log.error(`[${kind}-document] failed:`, e);
    send('vectorize-document-done', { title, success: false, error: e.message });
    return { success: false, error: e.message, stack: e.stack };
  } finally {
    documentIndexing.delete(documentId);
  }
}

ipcMain.handle('get-document-indexing', () => Object.fromEntries(documentIndexing));

// Incremental by content hash (see vectorizeDocument).
ipcMain.handle('vectorize-document', (event, { documentId }) => runDocumentIndexing(event, documentId, 'vectorize',
  progress => require('./workflow-runner').vectorizeDocument(documentId, progress)));

// Compares the chapter's text with its stored chunk hashes, not the vectorized flag that any save resets.
ipcMain.handle('get-document-vector-status', (event, { documentId }) => {
  try {
    const { computeDocumentVectorStatus, failedDocumentTagging } = require('./workflow-runner');
    const status = computeDocumentVectorStatus(documentId);
    const error = status === 'error' ? `Entity tagging failed: ${failedDocumentTagging(documentId)[0]?.error || 'unknown error'}` : '';
    return { success: true, status, error };
  } catch (e) {
    console.error('[get-document-vector-status] failed:', e);
    return { success: false, error: e.message, status: 'never' };
  }
});

ipcMain.handle('backfill-world-index', async (event, { chatId, tier = 'archive', full = true }) => {
  try {
    const { backfillWorldIndex } = require('./workflow-runner');
    // tier = which memory slice (archive | custom | searchable); full = re-tag every
    // chunk from scratch, otherwise only chunks that carry no tags yet ("index new").
    const res = await backfillWorldIndex(chatId || null, { full, tier });
    return { success: true, ...res };
  } catch (e) {
    console.error('[backfill-world-index] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('retag-document', (event, { documentId }) => runDocumentIndexing(event, documentId, 'retag',
  progress => require('./workflow-runner').retagDocumentChunks(documentId, progress)));

// Falls back to the raw literal for legacy rows.
ipcMain.handle('get-chat-memory-tags', async (event, { chatId }) => {
  try {
    const rows = db.prepare(
      `SELECT ct.chunkId AS chunkId, ct.entity AS entity,
              COALESCE(e.canonicalName, ct.entity) AS value
       FROM chunk_tags ct
       JOIN knowledge_chunks kc ON ct.chunkId = kc.id
       LEFT JOIN entities e ON ct.entity = e.id
       WHERE kc.ownerId = ? AND kc.ownerType = 'chat_memory' AND ct.entity IS NOT NULL`
    ).all(chatId);
    // One chip per entity per chunk (the same entity can carry several literal rows).
    const map = {};
    const seen = {};
    for (const r of rows) {
      if (!r.value) continue;
      const chunkSeen = (seen[r.chunkId] = seen[r.chunkId] || new Set());
      if (chunkSeen.has(r.entity)) continue;
      chunkSeen.add(r.entity);
      (map[r.chunkId] = map[r.chunkId] || []).push({ value: r.value, entity: r.entity });
    }
    return { success: true, tags: map };
  } catch (e) {
    console.error('[get-chat-memory-tags] failed:', e);
    return { success: false, error: e.message, tags: {} };
  }
});

// One query for the chunk loader and the viewer, so both show the same tags.
function getChatKbTags(chatId) {
    const rows = db.prepare(
      `SELECT ct.chunkId AS chunkId, ct.tag AS tag, ct.entity AS entity, ct.manual AS manual,
              COALESCE(e.canonicalName, ct.entity) AS value
       FROM chunk_tags ct
       JOIN knowledge_chunks kc ON ct.chunkId = kc.id
       LEFT JOIN entities e ON ct.entity = e.id
       WHERE kc.ownerId = ? AND kc.ownerType = 'chat_kb'`
    ).all(chatId);
    const map = {};
    const seenEnt = {};
    for (const r of rows) {
      const bucket = (map[r.chunkId] = map[r.chunkId] || { keywords: [], entities: [] });
      if (r.entity) {
        const seen = (seenEnt[r.chunkId] = seenEnt[r.chunkId] || new Set());
        if (r.value && !seen.has(r.entity)) { seen.add(r.entity); bucket.entities.push({ value: r.value, entity: r.entity }); }
      } else if (r.manual === 1 && r.tag) {
        if (!bucket.keywords.includes(r.tag)) bucket.keywords.push(r.tag);
      }
    }
    return map;
}

// Per-chunk tags for the file chunk viewer. keywords = the user's manual (yellow)
// tags; entities = blue tags (auto + user).
ipcMain.handle('get-chat-kb-tags', async (event, { chatId }) => {
  try {
    return { success: true, tags: getChatKbTags(chatId) };
  } catch (e) {
    console.error('[get-chat-kb-tags] failed:', e);
    return { success: false, error: e.message, tags: {} };
  }
});

// Keywords are manual rows; entities keep their provenance so a point edit never makes auto tags manual.
ipcMain.handle('set-chunk-tags', async (event, { chunkId, keywords = [], entities = [] }) => {
  try {
    if (!chunkId) return { success: false, error: 'chunkId required' };
    const cleanKeywords = [...new Set((keywords || []).map(k => {
      const t = String(k || '').trim().toLowerCase();
      return t ? (t.startsWith('#') ? t : `#${t}`) : null;
    }).filter(Boolean))];
    const entityIds = [...new Set((entities || []).filter(Boolean))];
    db.transaction(() => {
      // Yellow (user keywords): replace all manual literal rows.
      db.prepare('DELETE FROM chunk_tags WHERE chunkId = ? AND entity IS NULL AND manual = 1').run(chunkId);
      const insKw = db.prepare('INSERT OR IGNORE INTO chunk_tags (chunkId, tag, entity, manual) VALUES (?, ?, NULL, 1)');
      for (const kw of cleanKeywords) insKw.run(chunkId, kw);
      // Removing an automatic tag adds a suppression so a re-tag won't restore it.
      const existingEntities = db.prepare('SELECT tag, entity, manual FROM chunk_tags WHERE chunkId = ? AND entity IS NOT NULL').all(chunkId);
      const existingByEntity = new Map(existingEntities.map(row => [row.entity, row]));
      const suppress = db.prepare('INSERT OR IGNORE INTO chunk_tag_suppressions (chunkId, tag, entity) VALUES (?, ?, ?)');
      for (const row of existingEntities) {
        if (!entityIds.includes(row.entity) && (row.manual === null || row.manual === 0)) suppress.run(chunkId, row.tag, row.entity);
      }
      db.prepare('DELETE FROM chunk_tags WHERE chunkId = ? AND entity IS NOT NULL').run(chunkId);
      const insEnt = db.prepare('INSERT OR IGNORE INTO chunk_tags (chunkId, tag, entity, manual) VALUES (?, ?, ?, ?)');
      for (const eid of entityIds) {
        const ent = entitiesStore.getEntity(eid);
        if (ent) {
          const prior = existingByEntity.get(eid);
          insEnt.run(chunkId, prior?.tag || ent.type, eid, prior?.manual === 1 ? 1 : (prior ? 0 : 1));
        }
      }
    })();
    return { success: true };
  } catch (e) {
    console.error('[set-chunk-tags] failed:', e);
    return { success: false, error: e.message };
  }
});

// --- WORLDBUILD: per-workspace entity registry + relations ---

ipcMain.handle('list-worldbuild-field-definitions', async (event, { workspaceId, typeId } = {}) => {
  try {
    return { success: true, fields: worldbuildData.listFieldDefinitions(workspaceId, typeId) };
  } catch (e) {
    console.error('[list-worldbuild-field-definitions] failed:', e);
    return { success: false, error: e.message, fields: [] };
  }
});

ipcMain.handle('save-worldbuild-field-definition', async (event, definition = {}) => {
  try {
    return { success: true, field: worldbuildData.saveFieldDefinition(definition) };
  } catch (e) {
    console.error('[save-worldbuild-field-definition] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('preview-worldbuild-field-type-change', async (event, definition = {}) => {
  try {
    return { success: true, ...worldbuildData.previewFieldTypeChange(definition) };
  } catch (e) {
    console.error('[preview-worldbuild-field-type-change] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('apply-worldbuild-field-default', async (event, { workspaceId, fieldId } = {}) => {
  try {
    return { success: true, updated: worldbuildData.applyFieldDefaultToEmpty(workspaceId, fieldId) };
  } catch (e) {
    console.error('[apply-worldbuild-field-default] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('delete-worldbuild-field-definition', async (event, { workspaceId, fieldId } = {}) => {
  try {
    return { success: true, deleted: worldbuildData.deleteFieldDefinition(workspaceId, fieldId) };
  } catch (e) {
    console.error('[delete-worldbuild-field-definition] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('list-worldbuild-entity-templates', async (event, { workspaceId } = {}) => {
  try {
    return { success: true, templates: worldbuildData.listEntityTemplates(workspaceId) };
  } catch (e) {
    console.error('[list-worldbuild-entity-templates] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('save-worldbuild-entity-template', async (event, template) => {
  try {
    return { success: true, template: worldbuildData.saveEntityTemplate(template) };
  } catch (e) {
    console.error('[save-worldbuild-entity-template] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-worldbuild-subject-knowledge', async (event, { workspaceId, subjectId, asOf = null } = {}) => {
  try {
    return { success: true, projection: worldbuildData.getSubjectKnowledge(workspaceId, subjectId, { asOf }) };
  } catch (e) {
    console.error('[get-worldbuild-subject-knowledge] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('list-worldbuild-fact-holders', async (event, { workspaceId, factId } = {}) => {
  try {
    return { success: true, holders: worldbuildData.listFactHolders(workspaceId, factId) };
  } catch (e) {
    console.error('[list-worldbuild-fact-holders] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-worldbuild-first-knowledge-day', async (event, { workspaceId, subjectId } = {}) => {
  try {
    return { success: true, day: worldbuildData.firstSubjectKnowledgeDay(workspaceId, subjectId) };
  } catch (e) {
    console.error('[get-worldbuild-first-knowledge-day] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('trace-worldbuild-subject-record', async (event, { workspaceId, recordId } = {}) => {
  try {
    return { success: true, trace: worldbuildData.traceSubjectRecord(workspaceId, recordId) };
  } catch (e) {
    console.error('[trace-worldbuild-subject-record] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('save-worldbuild-subject-entry', async (event, payload = {}) => {
  try {
    return { success: true, projection: worldbuildData.saveSubjectEntry(payload) };
  } catch (e) {
    console.error('[save-worldbuild-subject-entry] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('delete-worldbuild-subject-entry', async (event, payload = {}) => {
  try {
    return { success: true, projection: worldbuildData.deleteSubjectEntry(payload) };
  } catch (e) {
    console.error('[delete-worldbuild-subject-entry] failed:', e);
    return { success: false, error: e.message };
  }
});

// A new or changed name tags every passage that already writes it. Never blocks the save.
function refreshNameTagsFor(workspaceId, entityIds = null) {
  if (!workspaceId) return;
  try {
    const { refreshWorkspaceNameTags } = require('./features/world-index/name-tags');
    refreshWorkspaceNameTags(db, workspaceId, { entityIds });
  } catch (e) {
    console.error('[Name tags] refresh failed (the entity was saved):', e.message);
  }
}

const NAME_FIELDS = ['canonicalName', 'aliases', 'type'];

// The review reads every passage of the workspace, so it reruns only when an input changes.
const entityReviewCache = new Map();

function entityReviewKey(entities, chunks) {
  const hash = crypto.createHash('sha1');
  for (const entity of entities) {
    let data = {};
    try { data = JSON.parse(entity.data || '{}') || {}; } catch { /* unreadable data reviews as empty */ }
    hash.update(JSON.stringify([entity.id, entity.type, entity.canonicalName, entity.aliases, entity.status, data.itemNature, data.nameReviewDismissed]));
  }
  for (const chunk of chunks) hash.update(`${chunk.id}\u0000${chunk.text}\u0000`);
  return hash.digest('hex');
}

ipcMain.handle('get-entity-review', async (event, { workspaceId } = {}) => {
  try {
    const { loadWorkspaceEntities, loadWorkspaceChunks } = require('./features/world-index/name-tags');
    const { assessEntityNames } = require('./features/world-index/name-quality');
    const entities = loadWorkspaceEntities(db, workspaceId);
    const chunks = loadWorkspaceChunks(db, workspaceId);
    const key = entityReviewKey(entities, chunks);
    const cached = entityReviewCache.get(workspaceId);
    if (cached?.key === key) return { success: true, items: cached.items };
    const items = assessEntityNames(entities, chunks.map(chunk => chunk.text));
    entityReviewCache.set(workspaceId, { key, items });
    return { success: true, items };
  } catch (e) {
    console.error('[get-entity-review] failed:', e);
    return { success: false, error: e.message, items: [] };
  }
});

ipcMain.handle('list-entities', async (event, { workspaceId, type } = {}) => {
  try {
    return { success: true, entities: entitiesStore.listEntities({ workspaceId, type: type || null }) };
  } catch (e) {
    console.error('[list-entities] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-entity', async (event, { id }) => {
  try {
    return { success: true, entity: entitiesStore.getEntity(id) };
  } catch (e) {
    console.error('[get-entity] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('create-entity', async (event, payload) => {
  try {
    const entity = entitiesStore.createEntity(payload || {});
    refreshNameTagsFor(entity?.workspaceId, [entity?.id]);
    return { success: true, entity };
  } catch (e) {
    console.error('[create-entity] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('resolve-entity-by-name', (event, { workspaceId, name }) => {
  try {
    const id = entitiesStore.resolveMention(name, null, workspaceId);
    return { entity: id ? entitiesStore.getEntity(id) : null };
  } catch (e) {
    console.error('[resolve-entity-by-name] failed:', e);
    return { entity: null };
  }
});

// Every plausible match, so the user disambiguates (unlike resolveMention).
ipcMain.handle('find-entity-candidates', (event, { workspaceId, mention }) => {
  try {
    return { success: true, candidates: entitiesStore.findCandidates(mention, workspaceId || null) };
  } catch (e) {
    console.error('[find-entity-candidates] failed:', e);
    return { success: false, error: e.message, candidates: [] };
  }
});

// Append a selection as an alias of an entity (dedup vs canonical + existing aliases).
// Every manual link teaches resolveMention, improving future auto-tagging.
ipcMain.handle('add-entity-alias', (event, { id, alias }) => {
  try {
    const ent = entitiesStore.getEntity(id);
    if (!ent) return { success: false };
    const a = String(alias || '').trim();
    const norm = s => String(s || '').trim().toLowerCase();
    const existing = Array.isArray(ent.aliases) ? ent.aliases : [];
    if (!a || norm(a) === norm(ent.canonicalName) || existing.some(x => norm(x) === norm(a))) {
      return { success: true, added: false };
    }
    entitiesStore.updateEntity(id, { aliases: [...existing, a] });
    refreshNameTagsFor(ent.workspaceId, [id]);
    return { success: true, added: true };
  } catch (e) {
    console.error('[add-entity-alias] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('update-entity', async (event, { id, fields }) => {
  try {
    const before = entitiesStore.getEntity(id);
    const entity = entitiesStore.updateEntityFromEditor(id, fields || {});
    const namesChanged = entity && before && NAME_FIELDS.some(field => JSON.stringify(before[field]) !== JSON.stringify(entity[field]));
    if (namesChanged) refreshNameTagsFor(entity.workspaceId, [id]);
    // A proposed entity is still being reviewed, not edited.
    if (entity && before && entity.status !== 'proposed') {
      worldChanges.recordSheetEdit(db, { workspaceId: entity.workspaceId, entityId: id, parts: worldChanges.editedParts(before, entity) });
    }
    return { success: true, entity };
  } catch (e) {
    console.error('[update-entity] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('delete-entity', async (event, { id }) => {
  try {
    const result = entitiesStore.deleteEntity(id);
    entityImages.sweep();
    return { success: true, ...result };
  } catch (e) {
    console.error('[delete-entity] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('merge-entity', async (event, { sourceId, targetId, prefer } = {}) => {
  try {
    const entity = entitiesStore.mergeEntity(sourceId, targetId, { prefer });
    entityImages.sweep();
    refreshNameTagsFor(entity?.workspaceId, [targetId]);
    return { success: true, entity };
  } catch (e) {
    console.error('[merge-entity] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('resolve-enrich-review', async (event, { id, accept, reject } = {}) => {
  try {
    return { success: true, entity: entitiesStore.resolveEnrichReview(id, { accept, reject }) };
  } catch (e) {
    console.error('[resolve-enrich-review] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('summarize-bulk-entities', async (event, { workspaceId, ids } = {}) => {
  try {
    const pending = worldbuildData.listPendingReviewIds(workspaceId, ids);
    return {
      success: true,
      ...entitiesStore.summarizeBulkEntities(workspaceId, ids),
      pendingSkills: pending.skillChangeIds.length,
      pendingNarrative: pending.narrativeEventIds.length,
    };
  } catch (e) {
    console.error('[summarize-bulk-entities] failed:', e);
    return { success: false, error: e.message };
  }
});

// A sheet's suggested updates include the skills the AI wants to give it, which live in the Rules.
function resolveBulkSkillChanges(workspaceId, ids, decision, result, countKey) {
  const { skillChangeIds } = worldbuildData.listPendingReviewIds(workspaceId, ids);
  if (!skillChangeIds.length) return result;
  const skills = getRoleplaySkills();
  const entityIds = new Set();
  for (const changeId of skillChangeIds) entityIds.add(skills.resolveChange(workspaceId, changeId, decision).entityId);
  return { ...result, skills: skillChangeIds.length, [countKey]: Math.max(result[countKey] || 0, entityIds.size) };
}

ipcMain.handle('bulk-manage-entities', async (event, { workspaceId, ids, action, policy } = {}) => {
  try {
    let result;
    if (action === 'policy') result = entitiesStore.bulkSetAiPolicy(workspaceId, ids, policy);
    else if (action === 'accept-proposed') result = entitiesStore.bulkAcceptProposed(workspaceId, ids);
    else if (action === 'accept-updates') result = resolveBulkSkillChanges(workspaceId, ids, 'approved', entitiesStore.bulkAcceptEnrichUpdates(workspaceId, ids), 'accepted');
    else if (action === 'reject-proposed') result = entitiesStore.bulkRejectProposed(workspaceId, ids);
    else if (action === 'reject-updates') result = resolveBulkSkillChanges(workspaceId, ids, 'rejected', entitiesStore.bulkRejectEnrichUpdates(workspaceId, ids), 'rejected');
    else if (action === 'reject-narrative') {
      const { narrativeEventIds } = worldbuildData.listPendingReviewIds(workspaceId, ids);
      const narrativeState = getNarrativeStateSystem();
      for (const eventId of narrativeEventIds) narrativeState.resolveEvent(workspaceId, eventId, 'rejected');
      result = { rejected: narrativeEventIds.length };
    }
    else if (action === 'reprocess') result = entitiesStore.resetEntityEnrichmentProgress(workspaceId, ids);
    else if (action === 'delete') { result = entitiesStore.bulkDeleteEntities(workspaceId, ids); entityImages.sweep(); }
    else throw new Error('unknown bulk entity action');
    return { success: true, ...result };
  } catch (e) {
    console.error('[bulk-manage-entities] failed:', e);
    return { success: false, error: e.message };
  }
});

// Tracked here because the starting view can unmount; a remounted view restores the overlay
// via get-enrich-status.
let enrichState = { running: false, workspaceId: null, progress: null };

ipcMain.handle('get-enrich-status', async () => ({ ...enrichState }));

ipcMain.handle('get-entity-enrichment-errors', async (event, { workspaceId } = {}) => {
  try {
    const errors = db.prepare(`SELECT id, entityId, entityName, entityType, error, createdAt
      FROM entity_enrichment_errors WHERE workspaceId = ? AND dismissedAt IS NULL ORDER BY createdAt DESC`).all(workspaceId);
    return { success: true, errors };
  } catch (e) {
    return { success: false, error: e.message, errors: [] };
  }
});

ipcMain.handle('dismiss-entity-enrichment-error', async (event, { id } = {}) => {
  try {
    db.prepare('UPDATE entity_enrichment_errors SET dismissedAt = ? WHERE id = ?').run(Date.now(), id);
    // A dismissed sheet will not retry, so the imported passages kept for it can go.
    const dismissed = db.prepare('SELECT workspaceId, entityId FROM entity_enrichment_errors WHERE id = ?').get(id);
    if (dismissed) {
      db.prepare("DELETE FROM entity_update_evidence WHERE workspace_id = ? AND entity_id = ? AND chunk_id LIKE 'import\\_%' ESCAPE '\\'").run(dismissed.workspaceId, dismissed.entityId);
      require('./workflow-runner').clearImportSources(dismissed.workspaceId);
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('enrich-entities', async (event, { workspaceId, entityIds = null, mode = 'update' } = {}) => {
  if (enrichState.running) return { success: false, error: 'An entity update is already running.' };
  enrichState = { running: true, workspaceId, progress: null, cancelRequested: false };
  const wc = event.sender;
  try {
    const { enrichEntities, cleanLoreToBackground } = require('./workflow-runner');
    const onProgress = (p) => {
      enrichState.progress = { workspaceId, ...p };
      try { wc.send('enrich-entities-progress', { workspaceId, ...p }); } catch (e) {}
    };
    const options = { entityIds: Array.isArray(entityIds) ? entityIds : null, shouldCancel: () => enrichState.cancelRequested };
    const res = mode === 'clean-lore'
      ? { mode, ...(await cleanLoreToBackground(workspaceId, { ...options, progressCallback: onProgress })) }
      : await enrichEntities(workspaceId, onProgress, options);
    try { wc.send('enrich-entities-complete', { workspaceId, success: true, ...res }); } catch (e) {}
    return { success: true, ...res };
  } catch (e) {
    console.error('[enrich-entities] failed:', e);
    try { wc.send('enrich-entities-complete', { workspaceId, success: false, error: e.message }); } catch (e2) {}
    return { success: false, error: e.message };
  } finally {
    enrichState = { running: false, workspaceId: null, progress: null };
  }
});

// Stop takes effect once the entity being read is finished.
ipcMain.handle('cancel-enrich-entities', async (event, { workspaceId } = {}) => {
  if (!enrichState.running || (workspaceId && enrichState.workspaceId !== workspaceId)) return { success: false };
  enrichState.cancelRequested = true;
  return { success: true };
});

// --- WORLDBUILD: Create with AI ---
// Files are parsed when added, so the list can say what each holds before anything is read.
const importSources = new Map();
const IMPORT_SOURCE_EXTENSIONS = ['png', 'json', 'txt', 'md', 'markdown', 'docx', 'pdf'];

async function inspectImportSource({ filePath = null, fileName = null, text = null }) {
  const { parseSource } = require('./features/worldbuild/source-import');
  const name = fileName || (filePath ? path.basename(filePath) : 'Pasted text');
  const key = `src_${crypto.randomUUID()}`;
  try {
    const extension = name.toLowerCase().split('.').pop();
    let parsed;
    if (text != null) parsed = parseSource({ fileName: name, text });
    else if (['png', 'json'].includes(extension)) parsed = parseSource({ fileName: name, buffer: fs.readFileSync(filePath), filePath });
    else if (IMPORT_SOURCE_EXTENSIONS.includes(extension)) parsed = parseSource({ fileName: name, text: await extractTextFromFile(filePath) });
    else throw new Error('Kallamo cannot read this kind of file.');
    importSources.set(key, parsed);
    const size = filePath ? fs.statSync(filePath).size : Buffer.byteLength(String(text || ''));
    const tokens = parsed.units.reduce((sum, unit) => sum + countTokens(unit.text), 0);
    return { key, fileName: name, kind: parsed.kind, size, tokens, passages: parsed.units.length, entries: parsed.entries || 0, cardName: parsed.name || null, portrait: Boolean(parsed.units[0]?.subject?.portraitPath) };
  } catch (e) {
    return { key, fileName: name, error: e.message };
  }
}

ipcMain.handle('pick-import-sources', async (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Add sources',
      filters: [{ name: 'Cards, lorebooks and text', extensions: IMPORT_SOURCE_EXTENSIONS }],
      properties: ['openFile', 'multiSelections'],
    });
    if (canceled || !filePaths?.length) return { success: true, sources: [] };
    return { success: true, sources: await Promise.all(filePaths.map(filePath => inspectImportSource({ filePath }))) };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('inspect-import-sources', async (event, { filePaths = [], pasted = null } = {}) => {
  try {
    const sources = await Promise.all((filePaths || []).map(filePath => inspectImportSource({ filePath })));
    if (pasted?.text) sources.push(await inspectImportSource({ fileName: pasted.name || 'Pasted text', text: pasted.text }));
    return { success: true, sources };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('discard-import-sources', async (event, { keys = [], workspaceId = null } = {}) => {
  for (const key of keys || []) importSources.delete(key);
  if (workspaceId) {
    const reading = importReadings.get(workspaceId);
    if (reading) reading.cancelled = true;
    require('./workflow-runner').discardImportSession(workspaceId);
  }
  return { success: true };
});

// Each reading gets its own flag, so a stop never reaches a reading started after it.
const importReadings = new Map();

ipcMain.handle('discover-import-sources', async (event, { workspaceId, keys = [] } = {}) => {
  const wc = event.sender;
  const reading = { cancelled: false };
  importReadings.set(workspaceId, reading);
  try {
    const sources = (keys || []).map(key => importSources.get(key)).filter(Boolean);
    if (!sources.length) return { success: false, error: 'Add the sources again: they are no longer available.' };
    const { discoverImportSources } = require('./workflow-runner');
    const result = await discoverImportSources(workspaceId, sources, {
      onProgress: (done, total) => { try { wc.send('import-sources-progress', { workspaceId, done, total }); } catch (e) {} },
      shouldCancel: () => reading.cancelled
    });
    return { success: true, ...result };
  } catch (e) {
    console.error('[discover-import-sources] failed:', e);
    return { success: false, error: e.message };
  } finally {
    if (importReadings.get(workspaceId) === reading) importReadings.delete(workspaceId);
  }
});

ipcMain.handle('cancel-discover-import-sources', async (event, { workspaceId } = {}) => {
  const reading = importReadings.get(workspaceId);
  if (reading) reading.cancelled = true;
  return { success: Boolean(reading) };
});

ipcMain.handle('estimate-import-fill', async (event, { workspaceId, decisions = [] } = {}) => {
  try {
    const { estimateImportFill } = require('./workflow-runner');
    return { success: true, ...estimateImportFill(workspaceId, decisions) };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('apply-import-sources', async (event, { workspaceId, decisions = [], keys = [] } = {}) => {
  try {
    const { applyImportSources } = require('./workflow-runner');
    const result = applyImportSources(workspaceId, decisions);
    // A card's own image becomes the portrait, never replacing one a sheet already has.
    let portraitsAdded = 0;
    for (const portrait of result.portraits) {
      try {
        if (!portrait.replace && entityImages.getPortrait(workspaceId, portrait.entityId)) continue;
        entityImages.setPortrait({ workspaceId, entityId: portrait.entityId, sourcePath: portrait.sourcePath });
        portraitsAdded++;
      } catch (e) { console.warn('[apply-import-sources] portrait skipped:', e.message); }
    }
    for (const key of keys || []) importSources.delete(key);
    // Nothing to fill means nothing will read the passages.
    if (!result.fillIds.length) require('./workflow-runner').clearImportSources(workspaceId);
    return { success: true, entityIds: result.entityIds, fillIds: result.fillIds, created: result.created, aliasesAdded: result.aliasesAdded, typeCounts: result.typeCounts, portraitsAdded };
  } catch (e) {
    console.error('[apply-import-sources] failed:', e);
    return { success: false, error: e.message };
  }
});

// What an export would carry, for the dialog to describe before anything is written.
ipcMain.handle('worldbuild-export-summary', async (event, { workspaceId } = {}) => {
  try {
    const data = entitiesStore.exportWorldbuild(workspaceId);
    const images = entityImages.listForExport(workspaceId, data.entities.map(entity => entity.ref));
    const packager = getRulesPackager();
    const rules = packager.hasRules(workspaceId)
      ? { ...packager.summary(workspaceId), timeRanges: getCalendarService().getTimeMatrix(db, workspaceId).categories.length }
      : null;
    const typeCounts = {};
    for (const entity of data.entities) typeCounts[entity.type] = (typeCounts[entity.type] || 0) + 1;
    const pendingReview = db.prepare("SELECT COUNT(*) AS count FROM entities WHERE workspaceId = ? AND status = 'proposed'").get(workspaceId)?.count || 0;
    const knowledge = exportAuthoredKnowledge({ db, worldbuildData, workspaceId, entityIds: data.entities.map(entity => entity.ref) });
    const refs = data.entities.map(entity => entity.ref);
    const facts = exportAuthoredFacts({ worldbuildData, workspaceId, entityIds: refs });
    const texts = inWorldTexts.exportItemTexts(db, workspaceId, refs);
    const templates = packageParts.exportTemplates(db, workspaceId);
    const placement = packageParts.exportPlacement(db, workspaceId, refs);
    return {
      success: true,
      entities: data.entities.length,
      knowledge: knowledge.entries.length,
      facts: facts.entries.length,
      templates: templates.templates.length,
      fields: templates.fields.length,
      occurrences: packageParts.exportOccurrences(db, workspaceId, refs).entries.length,
      chapters: packageParts.exportChapters(db, workspaceId, refs).entries.length,
      equipped: placement.equipment.length,
      placed: placement.placed.length,
      texts: texts.length,
      typeCounts,
      links: data.links.length,
      calendarName: getCalendarService().getCalendar(db, workspaceId)?.name || null,
      pendingReview,
      images: images.length,
      imageBytes: images.reduce((total, image) => total + image.bytes, 0),
      rules
    };
  } catch (e) { return { success: false, error: e.message }; }
});

// `exclude` leaves entities out, with everything that names them.
function buildWorldbuildPackage(workspaceId, { includeImages = true, includeCurrentValues = false, includeChapters = true, includeTexts = true, exclude = new Set() } = {}) {
  const data = entitiesStore.exportWorldbuild(workspaceId);
  if (exclude.size) {
    data.entities = data.entities.filter(entity => !exclude.has(entity.ref));
    data.links = data.links.filter(link => !exclude.has(link.fromRef) && !exclude.has(link.toRef));
  }
  const refs = data.entities.map(entity => entity.ref);
  data.calendar = getCalendarService().getCalendar(db, workspaceId);
  data.knowledge = exportAuthoredKnowledge({ db, worldbuildData, workspaceId, entityIds: refs });
  data.facts = exportAuthoredFacts({ worldbuildData, workspaceId, entityIds: refs });
  data.templates = packageParts.exportTemplates(db, workspaceId);
  data.occurrences = packageParts.exportOccurrences(db, workspaceId, refs);
  data.placement = packageParts.exportPlacement(db, workspaceId, refs);
  if (includeChapters) data.chapters = packageParts.exportChapters(db, workspaceId, refs);
  data.texts = includeTexts ? inWorldTexts.exportItemTexts(db, workspaceId, refs) : [];
  const packager = getRulesPackager();
  if (packager.hasRules(workspaceId)) {
    data.roleplayRules = packager.export(workspaceId, new Set(refs), Boolean(includeCurrentValues), getCalendarService().getTimeMatrix(db, workspaceId));
  }
  // Images go in as files under images/; the JSON names them by entity ref, never by a local path.
  const images = [];
  if (includeImages) {
    data.images = [];
    for (const image of entityImages.listForExport(workspaceId, refs)) {
      const file = `images/${image.entityId}/${image.kind}${path.extname(image.absolute).toLowerCase()}`;
      images.push({ file, absolute: image.absolute });
      // The file's own hash, so a new picture under the same name changes the package's hash too.
      const sha256 = crypto.createHash('sha256').update(fs.readFileSync(image.absolute)).digest('hex');
      data.images.push({ ref: image.entityId, kind: image.kind, file, focus: image.focus, sha256 });
    }
  }
  packageIdentity.stampUids(db, workspaceId, data);
  const writeZip = (filePath) => {
    const zip = new AdmZip();
    for (const image of images) zip.addFile(image.file, fs.readFileSync(image.absolute));
    zip.addFile('worldbuild.json', Buffer.from(JSON.stringify(data, null, 2), 'utf8'));
    zip.writeZip(filePath);
  };
  return { data, writeZip };
}

ipcMain.handle('export-worldbuild', async (event, { workspaceId, includeImages = true, includeCurrentValues = false, includeChapters = true } = {}) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const { data, writeZip } = buildWorldbuildPackage(workspaceId, { includeImages, includeCurrentValues, includeChapters });
    if (!data.entities.length) return { success: false, error: 'This Worldbuild is empty — nothing to export.' };
    const { filePath, canceled } = await dialog.showSaveDialog(win, {
      title: 'Export Worldbuild Package',
      defaultPath: path.join(os.homedir(), 'Downloads', 'worldbuild.klwb'),
      filters: [{ name: 'Kallamo Worldbuild Package', extensions: ['klwb'] }],
    });
    if (canceled || !filePath) return { cancelled: true };
    const keepIdentity = packageIdentity.stampIdentity(db, workspaceId, data);
    writeZip(filePath);
    keepIdentity();
    return { success: true, filePath, entities: data.entities.length, links: data.links.length };
  } catch (e) {
    console.error('[export-worldbuild] failed:', e);
    return { success: false, error: e.message };
  }
});

function readWorldbuildPackage(filePath) {
  const zip = new AdmZip(filePath);
  const entry = zip.getEntry('worldbuild.json');
  if (!entry) throw new Error('Invalid package: worldbuild.json not found inside.');
  return JSON.parse(zip.readAsText(entry));
}

// Picks a package and says whether its roleplay rules need a choice before anything is written.
ipcMain.handle('inspect-worldbuild-package', async (event, { workspaceId } = {}) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Import Worldbuild Package',
      filters: [{ name: 'Kallamo Worldbuild Package', extensions: ['klwb'] }],
      properties: ['openFile'],
    });
    if (canceled || !filePaths || !filePaths.length) return { cancelled: true };
    let payload;
    try { payload = readWorldbuildPackage(filePaths[0]); }
    catch (e) { return { success: false, error: 'Could not read the package. It is not a valid Worldbuild file.' }; }
    const entities = Array.isArray(payload?.entities) ? payload.entities.length : 0;
    const typeCounts = {};
    for (const entity of payload?.entities || []) if (entity?.type) typeCounts[entity.type] = (typeCounts[entity.type] || 0) + 1;
    const rules = payload?.roleplayRules
      ? getRulesPackager().difference(workspaceId, payload.roleplayRules, getCalendarService().getTimeMatrix(db, workspaceId))
      : null;
    // Dates that do not fit the package's calendar are shown with where they would move.
    const calendarService = getCalendarService();
    const currentCalendar = calendarService.normalizeCalendar(calendarService.getCalendar(db, workspaceId));
    let calendar = null;
    if (payload?.calendar) {
      const incoming = calendarService.normalizeCalendar(payload.calendar);
      const same = JSON.stringify(currentCalendar) === JSON.stringify(incoming);
      const invalid = same ? [] : calendarService.collectInvalidDates(db, workspaceId, incoming);
      calendar = {
        same,
        packageName: incoming.name || 'Unnamed calendar',
        currentName: currentCalendar?.name || 'Unnamed calendar',
        clockResets: invalid.some(item => item.kind === 'roleplay'),
        datesToAdjust: invalid.filter(item => item.kind === 'entity').map(item => ({
          key: item.key,
          entityName: item.entityName,
          label: item.label,
          from: calendarService.describeDate(currentCalendar, item.date),
          to: calendarService.describeDate(incoming, item.suggestedDate)
        }))
      };
    }
    let fileBytes = 0;
    try { fileBytes = fs.statSync(filePaths[0]).size; } catch { fileBytes = 0; }
    return {
      success: true,
      filePath: filePaths[0],
      fileName: path.basename(filePaths[0]),
      fileBytes,
      entities,
      typeCounts,
      links: Array.isArray(payload?.links) ? payload.links.length : 0,
      knowledge: Array.isArray(payload?.knowledge?.entries) ? payload.knowledge.entries.length : 0,
      facts: Array.isArray(payload?.facts?.entries) ? payload.facts.entries.length : 0,
      texts: Array.isArray(payload?.texts) ? payload.texts.length : 0,
      templates: Array.isArray(payload?.templates?.templates) ? payload.templates.templates.length : 0,
      fields: Array.isArray(payload?.templates?.fields) ? payload.templates.fields.length : 0,
      occurrences: Array.isArray(payload?.occurrences?.entries) ? payload.occurrences.entries.length : 0,
      chapters: Array.isArray(payload?.chapters?.entries) ? payload.chapters.entries.length : 0,
      equipped: Array.isArray(payload?.placement?.equipment) ? payload.placement.equipment.length : 0,
      placed: Array.isArray(payload?.placement?.placed) ? payload.placement.placed.length : 0,
      images: Array.isArray(payload?.images) ? payload.images.length : 0,
      calendar,
      rules,
      worldHasEntities: (db.prepare("SELECT COUNT(*) AS count FROM entities WHERE workspaceId = ? AND status != 'proposed'").get(workspaceId)?.count || 0) > 0,
      currentValues: Boolean(payload?.roleplayRules?.currentValues)
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('import-worldbuild', async (event, { workspaceId, filePath, rulesMode = 'merge', calendarMode = null, clearDates = [] } = {}) => {
  try {
    if (!filePath || !fs.existsSync(filePath)) return { success: false, error: 'Choose a Worldbuild package to import.' };
    let payload;
    try { payload = readWorldbuildPackage(filePath); }
    catch (e) { return { success: false, error: 'Could not read the package. It is not a valid Worldbuild file.' }; }
    return importWorldbuildPayload(workspaceId, filePath, payload, { rulesMode, calendarMode, clearDates });
  } catch (e) {
    console.error('[import-worldbuild] failed:', e);
    return { success: false, error: e.message };
  }
});

// `withIdMap` also returns the package ref → new entity id map, for callers inside the main process.
function importWorldbuildPayload(workspaceId, filePath, payload, { rulesMode = 'merge', calendarMode = null, clearDates = [], confirmed = false, withIdMap = false } = {}) {
  const existingEntityCount = db.prepare(
    "SELECT COUNT(*) AS count FROM entities WHERE workspaceId = ? AND status != 'proposed'"
  ).get(workspaceId)?.count || 0;
  // Entities first, so a package that fails to land leaves this world's calendar untouched.
  const { idMap, linkIdByEnds, ...res } = entitiesStore.importWorldbuild(workspaceId, payload, { confirmed });
  // Each identified part's ref → the id it landed under, for the origin recorded at the end.
  const landed = { entities: idMap, knowledge: new Map(), facts: new Map(), occurrences: new Map(), texts: new Map(), chapters: new Map() };
  let calendarImported = false;
  let calendarConflict = false;
  if (payload.calendar && calendarMode) {
    if (calendarMode === 'replace') {
      const calendarResult = getCalendarService().adoptCalendar(db, workspaceId, payload.calendar, Array.isArray(clearDates) ? clearDates : []);
      calendarImported = calendarResult.saved;
      calendarConflict = !calendarResult.saved;
    }
  } else if (payload.calendar) {
    const currentCalendar = getCalendarService().getCalendar(db, workspaceId);
    if (existingEntityCount === 0) {
      const calendarResult = getCalendarService().adoptCalendar(db, workspaceId, payload.calendar);
      calendarImported = calendarResult.saved;
      calendarConflict = !calendarResult.saved;
    } else {
      calendarConflict = JSON.stringify(currentCalendar) !== JSON.stringify(payload.calendar);
    }
  }
  // Packages without images stay valid; each image is checked before it is copied in.
  let imagesAdded = 0;
  if (Array.isArray(payload.images)) {
    const zip = new AdmZip(filePath);
    for (const image of payload.images) {
      const entityId = idMap.get(image?.ref);
      const file = String(image?.file || '');
      if (!entityId || !['portrait', 'background'].includes(image?.kind)) continue;
      if (!file.startsWith('images/') || file.includes('..') || file.includes('\\')) continue;
      const entry = zip.getEntry(file);
      if (!entry) continue;
      try {
        if (entityImages.importPackaged({ workspaceId, entityId, kind: image.kind, buffer: entry.getData(), extension: path.extname(file).toLowerCase(), focus: image.focus })) imagesAdded += 1;
      } catch (error) { console.warn('[import-worldbuild] skipped an image:', error.message); }
    }
  }
  let rulesImported = false;
  if (payload.roleplayRules && ['merge', 'replace', 'skip'].includes(rulesMode)) {
    const outcome = getRulesPackager().import(workspaceId, payload.roleplayRules, rulesMode, idMap);
    if (outcome.timeMatrix) getCalendarService().saveTimeMatrix(db, workspaceId, payload.roleplayRules.timeMatrix);
    rulesImported = rulesMode !== 'skip';
  }
  // After the rules, so a statement can name anything the package brought.
  const knowledgeResult = importAuthoredKnowledge({ db, worldbuildData, workspaceId, knowledge: payload.knowledge, idMap, linkIdByEnds, landed: landed.knowledge });
  const factResult = importAuthoredFacts({ worldbuildData, workspaceId, facts: payload.facts, idMap, landed: landed.facts });
  const templateResult = packageParts.importTemplates({ db, worldbuildData, workspaceId, templates: payload.templates, idMap });
  const { EventOccurrenceService } = require('../../dist-main/main/features/worldbuild/event-occurrences');
  const occurrenceResult = packageParts.importOccurrences({
    db, service: new EventOccurrenceService(db, getCalendarService(), { includeProposed: true }), workspaceId, occurrences: payload.occurrences, idMap,
    landed: landed.occurrences
  });
  const placementResult = packageParts.importPlacement({ db, workspaceId, placement: payload.placement, idMap });
  const writing = {
    createFolder: insertFolder,
    createDocument: ({ workspaceId: ws, folderId, title, content }) => insertDocumentWithDefaults({ workspaceId: ws, folderId, title, content })
  };
  const textResult = inWorldTexts.importItemTexts(db, workspaceId, payload.texts, idMap, writing, landed.texts);
  const chapterResult = packageParts.importChapters({ db, workspaceId, chapters: payload.chapters, idMap, ...writing, landed: landed.chapters });
  packageIdentity.recordImport(db, workspaceId, payload, landed);
  refreshNameTagsFor(workspaceId);
  return {
    success: true, ...res, ...knowledgeResult, ...factResult, ...templateResult, ...occurrenceResult, ...placementResult,
    ...textResult, ...chapterResult, imagesAdded, calendarImported, calendarConflict, rulesImported,
    ...(withIdMap ? { idMap } : {})
  };
}

ipcMain.handle('get-entity-links', async (event, { id, direction, relType } = {}) => {
  try {
    const links = direction === 'to'
      ? entitiesStore.getLinksTo(id, relType || null)
      : entitiesStore.getLinksFrom(id, relType || null);
    return { success: true, links };
  } catch (e) {
    console.error('[get-entity-links] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('set-entity-link', async (event, payload) => {
  try {
    const result = entitiesStore.setLink(payload || {});
    if (result.id && payload?.workspaceId && payload?.toId) {
      // A former member keeps both awareness cards: leaving a faction does not erase what
      // someone knew. What they lose is membership itself, and every reader of member_of
      // (context, epistemic resolver, occurrence audiences) stops counting them for free.
      const mappings = payload.relType === 'related_to'
        ? { ownerId: payload.fromId, targetId: payload.toId, sourceType: 'relationship' }
        : payload.relType === 'member_of' || payload.relType === 'former_member_of'
          ? [
              { ownerId: payload.fromId, targetId: payload.toId, sourceType: 'faction-membership' },
              { ownerId: payload.toId, targetId: payload.fromId, sourceType: 'faction-membership', audienceType: 'all-members' },
            ]
          : payload.relType === 'owned_by'
            ? { ownerId: payload.toId, targetId: payload.fromId, sourceType: 'inventory' }
            : null;
      for (const mapping of Array.isArray(mappings) ? mappings : mappings ? [mappings] : []) {
        worldbuildData.ensureAwareness({ workspaceId: payload.workspaceId, ...mapping, sourceId: result.id });
      }
    }
    return { success: true, ...result };
  } catch (e) {
    console.error('[set-entity-link] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('remove-entity-link', async (event, { linkId }) => {
  try {
    return { success: true, ...entitiesStore.removeLink(linkId) };
  } catch (e) {
    console.error('[remove-entity-link] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('update-entity-link-label', async (event, { linkId, label } = {}) => {
  try {
    return { success: true, ...entitiesStore.updateLinkLabel(linkId, label) };
  } catch (e) {
    console.error('[update-entity-link-label] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('update-directive-enabled', async (event, { id, enabled }) => {
  db.prepare('UPDATE pinned_directives SET enabled = ?, last_modified = ? WHERE id = ?').run(enabled ? 1 : 0, Date.now(), id);
  return { success: true };
});

ipcMain.handle('delete-directive', async (event, { id }) => {
  db.prepare('DELETE FROM pinned_directives WHERE id = ?').run(id);
  return { success: true };
});

// Export a chapter to PDF. The renderer composes a self-contained HTML document;
// it loads in a hidden window and prints paginated via webContents.printToPDF.
ipcMain.handle('export-document-pdf', async (event, { html, title, pageSize, pageWidth, pageHeight, margins, paginate, contentHeight, pageNumbers }) => {
  let pdfWin = null;
  try {
    const parent = BrowserWindow.getFocusedWindow();
    const saveResult = await dialog.showSaveDialog(parent, {
      title: 'Export chapter to PDF',
      defaultPath: `${(title || 'chapter').replace(/[\\/:*?"<>|]/g, '_')}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    if (saveResult.canceled || !saveResult.filePath) return { canceled: true };

    pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
    await pdfWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));

    const MAX_MICRON = Math.round(200 * 25400); // PDF max page dimension ~200in
    const px2micron = (px) => Math.min(Math.round((px / 96) * 25400), MAX_MICRON);
    // Margins match the HTML @page rule, so either precedence gives the same result.
    const inch = (v) => (v || 0) / 96;
    const opts = {
      printBackground: true,
      margins: margins
        ? { marginType: 'custom', top: inch(margins.top), right: inch(margins.right), bottom: inch(margins.bottom), left: inch(margins.left) }
        : { marginType: 'none' },
    };
    if (paginate === false && pageWidth && contentHeight) {
      // Single continuous page sized to the measured content (clamped to PDF max).
      opts.pageSize = { width: px2micron(pageWidth), height: px2micron(contentHeight) };
    } else if (pageSize === 'A4' || pageSize === 'Letter') {
      opts.pageSize = pageSize;
    } else if (pageWidth && pageHeight) {
      opts.pageSize = { width: px2micron(pageWidth), height: px2micron(pageHeight) };
    }

    const wantNumbers = pageNumbers && pageNumbers.enabled && paginate !== false;
    if (wantNumbers) {
      opts.displayHeaderFooter = true;
      opts.headerTemplate = '<span></span>';
      const justify = pageNumbers.position === 'left' ? 'flex-start' : pageNumbers.position === 'right' ? 'flex-end' : 'center';
      const pad = pageNumbers.position === 'left' ? `padding-left:${(margins?.left || 0) / 96}in;`
        : pageNumbers.position === 'right' ? `padding-right:${(margins?.right || 0) / 96}in;` : '';
      opts.footerTemplate = `<div style="width:100%;font-size:10px;display:flex;justify-content:${justify};${pad}"><span class="pageNumber"></span></div>`;
    }

    const data = await pdfWin.webContents.printToPDF(opts);
    fs.writeFileSync(saveResult.filePath, data);
    return { success: true, filePath: saveResult.filePath };
  } catch (e) {
    console.error('[Writing Desk] PDF export failed:', e);
    return { error: e.message };
  } finally {
    if (pdfWin && !pdfWin.isDestroyed()) pdfWin.close();
  }
});

// Uses `docx`: html-to-docx produced files Word refused to open.
ipcMain.handle('export-document-docx', async (event, { docJson, title, page, margins, pageNumbers, pageNumberStart }) => {
  try {
    const parent = BrowserWindow.getFocusedWindow();
    const saveResult = await dialog.showSaveDialog(parent, {
      title: 'Export chapter to Word',
      defaultPath: `${(title || 'chapter').replace(/[\\/:*?"<>|]/g, '_')}.docx`,
      filters: [{ name: 'Word document', extensions: ['docx'] }]
    });
    if (saveResult.canceled || !saveResult.filePath) return { canceled: true };

    const { buildDocxBuffer } = require('./docx-export');
    const buffer = await buildDocxBuffer(docJson, page || {}, { margins, pageNumbers, pageNumberStart });
    fs.writeFileSync(saveResult.filePath, buffer);
    return { success: true, filePath: saveResult.filePath };
  } catch (e) {
    console.error('[Writing Desk] DOCX export failed:', e);
    return { error: e.message };
  }
});

ipcMain.handle('export-book-docx', async (event, { chapters, title, page, margins, pageNumbers, pageNumberStart, toc, tocTitle, tocAlign, chapterTitles }) => {
  try {
    const parent = BrowserWindow.getFocusedWindow();
    const saveResult = await dialog.showSaveDialog(parent, {
      title: 'Export book to Word',
      defaultPath: `${(title || 'book').replace(/[\\/:*?"<>|]/g, '_')}.docx`,
      filters: [{ name: 'Word document', extensions: ['docx'] }]
    });
    if (saveResult.canceled || !saveResult.filePath) return { canceled: true };

    const { buildBookDocxBuffer } = require('./docx-export');
    const buffer = await buildBookDocxBuffer(chapters || [], page || {}, { margins, pageNumbers, pageNumberStart, toc, tocTitle, tocAlign, chapterTitles });
    fs.writeFileSync(saveResult.filePath, buffer);
    return { success: true, filePath: saveResult.filePath };
  } catch (e) {
    console.error('[Writing Desk] Book DOCX export failed:', e);
    return { error: e.message };
  }
});

// DOCX returns rich HTML; pdf/txt/md return plain text.
ipcMain.handle('import-document', async (event, { } = {}) => {
  try {
    const win = BrowserWindow.getFocusedWindow();
    const openResult = await dialog.showOpenDialog(win, {
      title: 'Import chapter',
      properties: ['openFile'],
      filters: [{ name: 'Documents', extensions: ['docx', 'pdf', 'txt', 'md'] }]
    });
    if (openResult.canceled || !openResult.filePaths || openResult.filePaths.length === 0) {
      return { canceled: true };
    }
    const filePath = openResult.filePaths[0];
    const ext = path.extname(filePath).toLowerCase();
    const baseName = path.basename(filePath, ext) || 'Imported';
    if (ext === '.docx') {
      const html = await extractDocxHtml(filePath);
      return { kind: 'html', html, baseName };
    }
    const text = await extractTextFromFile(filePath);
    return { kind: 'text', text, baseName };
  } catch (e) {
    console.error('[Writing Desk] Import failed:', e);
    return { error: e.message };
  }
});

// First prose paragraph of a reply as plain text: skips stat headers, rules and lists.
function replyExcerpt(content, max = 240) {
  const paragraphs = String(content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .split(/\n\s*\n/)
    .map(p => p
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`#>~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim())
    .filter(Boolean);
  const prose = paragraphs.find(p => p.length >= 60 && !/^[-=]{3,}$/.test(p) && (p.match(/\|/g) || []).length < 2) || paragraphs[0] || '';
  return prose.length > max ? `${prose.slice(0, max).replace(/\s+\S*$/, '')}…` : prose;
}

let evenwellOnboarding = null;
function getEvenwellOnboarding() {
  if (!evenwellOnboarding) {
    const { createEvenwellOnboarding } = require('./features/onboarding/evenwell-seed');
    const { setWorkspaceExperienceMode } = require('../../dist-main/main/features/narrative/mode-orchestration');
    evenwellOnboarding = createEvenwellOnboarding({
      db,
      readPackage: readWorldbuildPackage,
      importPayload: importWorldbuildPayload,
      roleplay: getRoleplaySystem,
      calendar: getCalendarService(),
      setExperienceMode: (workspaceId, mode) => setWorkspaceExperienceMode(db, workspaceId, mode),
      purgeWorkspace,
      worldbuildData,
      setBackground: (workspaceId, packagePath, file) => {
        const entry = new AdmZip(packagePath).getEntry(file);
        if (!entry) return;
        const chatDir = path.join(chatsDir, workspaceId);
        fs.mkdirSync(chatDir, { recursive: true });
        const destination = path.join(chatDir, `bg_image_${Date.now()}${path.extname(file).toLowerCase()}`);
        fs.writeFileSync(destination, entry.getData());
        db.prepare('UPDATE chats SET backgroundImage = ? WHERE id = ?').run(destination, workspaceId);
      }
    });
  }
  return evenwellOnboarding;
}

ipcMain.handle('get-onboarding-story', async (event, { workspaceId } = {}) => {
  try { return { success: true, story: getEvenwellOnboarding().getStory(workspaceId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-onboarding-stage', async (event, { workspaceId, stage } = {}) => {
  try { return { success: true, story: getEvenwellOnboarding().setStage(workspaceId, stage) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('begin-onboarding-story', async (event, { workspaceId, entityId } = {}) => {
  try { return { success: true, ...getEvenwellOnboarding().begin(workspaceId, entityId) }; }
  catch (error) {
    log.error('[Onboarding] Starting the story failed:', error);
    return { success: false, error: error.message };
  }
});

let newStoryService = null;
function getNewStoryService() {
  if (!newStoryService) {
    const { createNewStoryService } = require('./features/workspace/new-story');
    const { setWorkspaceExperienceMode } = require('../../dist-main/main/features/narrative/mode-orchestration');
    newStoryService = createNewStoryService({
      db,
      buildPackage: (workspaceId, { exclude }) => buildWorldbuildPackage(workspaceId, { includeChapters: false, includeTexts: false, exclude }),
      importPayload: importWorldbuildPayload,
      roleplay: getRoleplaySystem,
      setExperienceMode: (workspaceId, mode) => setWorkspaceExperienceMode(db, workspaceId, mode),
      purgeWorkspace: workspaceId => purgeWorkspace(db, workspaceId),
      evenwell: getEvenwellOnboarding(),
      tempPath: name => path.join(os.tmpdir(), name),
      removeFile: file => fs.rmSync(file, { force: true }),
      copyBackground: (source, workspaceId) => {
        if (!fs.existsSync(source)) return;
        const chatDir = path.join(chatsDir, workspaceId);
        fs.mkdirSync(chatDir, { recursive: true });
        const destination = path.join(chatDir, `bg_image_${Date.now()}${path.extname(source).toLowerCase()}`);
        fs.copyFileSync(source, destination);
        db.prepare('UPDATE chats SET backgroundImage = ? WHERE id = ?').run(destination, workspaceId);
      }
    });
  }
  return newStoryService;
}

ipcMain.handle('preview-new-story', async (event, { workspaceId } = {}) => {
  try { return { success: true, ...getNewStoryService().preview(workspaceId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('start-new-story', async (event, { workspaceId, title } = {}) => {
  try {
    const onProgress = step => { if (!event.sender.isDestroyed()) event.sender.send('new-story-progress', { workspaceId, step }); };
    const result = await getNewStoryService().start(workspaceId, { title, onProgress });
    refreshNameTagsFor(result.id);
    return { success: true, ...result };
  } catch (error) {
    log.error('[Workspaces] Starting a new story failed:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('restore-evenwell-workspace', async () => {
  try {
    return { success: true, id: getEvenwellOnboarding().seed() };
  } catch (error) {
    log.error('[Workspaces] Restoring Evenwell failed:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('restore-example-workspace', async () => {
  try {
    return { success: true, id: db.restoreExampleWorkspace() };
  } catch (error) {
    log.error('[Workspaces] Restoring the sample story failed:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-chats', async () => {
  try {
    const rows = db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM messages m WHERE m.chatId = c.id) as messageCount,
        (SELECT COUNT(*) FROM entities e WHERE e.workspaceId = c.id) as entityCount,
        (SELECT COUNT(*) FROM documents d WHERE d.workspaceId = c.id) as documentCount,
        (SELECT mode FROM workspace_experience_modes x WHERE x.workspace_id = c.id) as experienceMode
      FROM chats c
    `).all();
    const building = pendingWorkspaceIds(db);
    if (building.size) rows.splice(0, rows.length, ...rows.filter(row => !building.has(row.id)));
    // The home screen previews each workspace's latest AI reply.
    // A roleplay workspace previews where its story stopped, not the talk beside it.
    const lastReply = db.prepare(`
      SELECT aiName, aiColor, content, createdAt FROM messages
      WHERE chatId = ? AND thread = ? AND role != 'user' ORDER BY createdAt DESC LIMIT 1
    `);
    const locationName = db.prepare('SELECT canonicalName FROM entities WHERE id = ? AND workspaceId = ?');
    // Kept with the mode off too, so the Chat can say the story is still there.
    const roleplayCount = db.prepare("SELECT COUNT(*) AS count FROM messages WHERE chatId = ? AND thread = 'roleplay'");
    // Where a roleplay stopped: the scene's location, its background and the story clock.
    const roleplayScene = (workspaceId) => {
      try {
        const roleplay = getRoleplaySystem();
        const calendar = getCalendarService();
        const locationId = roleplay.getScene(workspaceId)?.locationId || null;
        const location = locationId ? locationName.get(locationId, workspaceId) : null;
        const background = location ? withBackground(workspaceId, roleplay.getLocationBackground(workspaceId, locationId)) : null;
        const clock = calendar.formatClock(calendar.getCalendar(db, workspaceId), calendar.getRoleplayClock(db, workspaceId));
        return {
          locationName: location?.canonicalName || null,
          // A missing file falls back to the cover instead of a broken image.
          background: background?.imagePath && fs.existsSync(background.imagePath) ? { path: background.imagePath, focus: background.focus || null } : null,
          time: clock.time || null,
          date: clock.date || null,
        };
      } catch (error) {
        console.warn('[get-chats] roleplay scene unavailable:', error.message);
        return null;
      }
    };
    return rows.map(r => ({
      ...r,
      experienceMode: r.experienceMode === 'roleplay' ? 'roleplay' : 'standard',
      roleplayScene: r.experienceMode === 'roleplay' ? roleplayScene(r.id) : null,
      roleplayThread: r.experienceMode === 'roleplay' ? readThreadState(db, r.id, 'roleplay') : null,
      roleplayMessageCount: roleplayCount.get(r.id).count,
      lastReply: (() => {
        const reply = lastReply.get(r.id, r.experienceMode === 'roleplay' ? 'roleplay' : 'chat') || lastReply.get(r.id, 'chat');
        return reply ? { aiName: reply.aiName, aiColor: reply.aiColor, excerpt: replyExcerpt(reply.content), createdAt: reply.createdAt } : null;
      })(),
      activeProfiles: JSON.parse(r.activeProfiles || '[]'),
      activeWorkflows: JSON.parse(r.activeWorkflows || '[]'),
      memoryBlocks: JSON.parse(r.memoryBlocks || '[]'),
      knowledgeFiles: JSON.parse(r.knowledgeFiles || '[]')
    }));
  } catch (e) {
    console.error("Error loading chats:", e);
    return [];
  }
});

ipcMain.handle('ensure-worldbuild-awareness', async (event, payload = {}) => {
  try {
    return { success: true, card: worldbuildData.ensureAwareness(payload) };
  } catch (e) {
    console.error('[ensure-worldbuild-awareness] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('worldbuild-know-each-other', async (event, payload = {}) => {
  try {
    return { success: true, ...worldbuildData.knowEachOther(payload) };
  } catch (e) {
    console.error('[worldbuild-know-each-other] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('set-worldbuild-known-fields', async (event, payload = {}) => {
  try {
    return { success: true, card: worldbuildData.setKnownFields(payload) };
  } catch (e) {
    console.error('[set-worldbuild-known-fields] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('mark-worldbuild-current-fields-known', async (event, payload = {}) => {
  try {
    return { success: true, card: worldbuildData.markCurrentFieldsKnown(payload) };
  } catch (e) {
    console.error('[mark-worldbuild-current-fields-known] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('set-worldbuild-known-relationships', async (event, payload = {}) => {
  try {
    return { success: true, card: worldbuildData.setKnownRelationships(payload) };
  } catch (e) {
    console.error('[set-worldbuild-known-relationships] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('remove-worldbuild-knowledge-card', async (event, payload = {}) => {
  try {
    worldbuildData.removeKnowledgeCard(payload);
    return { success: true };
  } catch (e) {
    console.error('[remove-worldbuild-knowledge-card] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('set-worldbuild-knowledge-audience', async (event, payload = {}) => {
  try {
    return { success: true, card: worldbuildData.setKnowledgeAudience(payload) };
  } catch (e) {
    console.error('[set-worldbuild-knowledge-audience] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('list-worldbuild-facts', async (event, { workspaceId } = {}) => {
  try {
    return { success: true, facts: worldbuildData.listWorldFacts(workspaceId) };
  } catch (e) {
    console.error('[list-worldbuild-facts] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('save-worldbuild-fact', async (event, payload = {}) => {
  try {
    return { success: true, facts: worldbuildData.saveWorldFact(payload) };
  } catch (e) {
    console.error('[save-worldbuild-fact] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('delete-worldbuild-fact', async (event, payload = {}) => {
  try {
    return { success: true, facts: worldbuildData.deleteWorldFact(payload) };
  } catch (e) {
    console.error('[delete-worldbuild-fact] failed:', e);
    return { success: false, error: e.message };
  }
});

function getEventOccurrenceService() {
  const { EventOccurrenceService } = require('../../dist-main/main/features/worldbuild/event-occurrences');
  return new EventOccurrenceService(db, getCalendarService());
}

ipcMain.handle('list-worldbuild-event-occurrences', async (event, { workspaceId, eventEntityId } = {}) => {
  try {
    return { success: true, occurrences: getEventOccurrenceService().list(workspaceId, eventEntityId) };
  } catch (e) {
    console.error('[list-worldbuild-event-occurrences] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('create-worldbuild-event-occurrence', async (event, payload = {}) => {
  try {
    return { success: true, occurrence: getEventOccurrenceService().createManual(payload) };
  } catch (e) {
    console.error('[create-worldbuild-event-occurrence] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('update-worldbuild-event-occurrence', async (event, payload = {}) => {
  try {
    return { success: true, occurrence: getEventOccurrenceService().updateManual(payload) };
  } catch (e) {
    console.error('[update-worldbuild-event-occurrence] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('delete-worldbuild-event-occurrence', async (event, { workspaceId, occurrenceId, eventEntityId } = {}) => {
  try {
    return { success: true, deleted: getEventOccurrenceService().deleteManual(workspaceId, occurrenceId, eventEntityId) };
  } catch (e) {
    console.error('[delete-worldbuild-event-occurrence] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-worldbuild-subject-review', async (event, { workspaceId, subjectId } = {}) => {
  try {
    return { success: true, review: worldbuildData.getSubjectReview(workspaceId, subjectId) };
  } catch (e) {
    console.error('[get-worldbuild-subject-review] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('list-worldbuild-review-counts', async (event, { workspaceId } = {}) => {
  try {
    return { success: true, counts: worldbuildData.listReviewCounts(workspaceId) };
  } catch (e) {
    console.error('[list-worldbuild-review-counts] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('set-inventory-item', async (event, payload) => {
  try {
    const result = entitiesStore.setInventoryLink(payload || {});
    if (result.id && payload?.workspaceId && payload?.holderId && payload?.itemId) {
      worldbuildData.ensureAwareness({
        workspaceId: payload.workspaceId,
        ownerId: payload.holderId,
        targetId: payload.itemId,
        sourceType: 'inventory',
        sourceId: result.id,
      });
    }
    return { success: true, ...result };
  } catch (e) {
    console.error('[set-inventory-item] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-workspace-experience-mode', async (event, { workspaceId } = {}) => {
  try {
    const { getWorkspaceExperienceMode } = require('../../dist-main/main/features/narrative/mode-orchestration');
    return { success: true, mode: getWorkspaceExperienceMode(db, workspaceId) };
  } catch (error) {
    console.error('[get-workspace-experience-mode] failed:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('set-workspace-experience-mode', async (event, { workspaceId, mode } = {}) => {
  try {
    const { setWorkspaceExperienceMode } = require('../../dist-main/main/features/narrative/mode-orchestration');
    return { success: true, mode: setWorkspaceExperienceMode(db, workspaceId, mode) };
  } catch (error) {
    console.error('[set-workspace-experience-mode] failed:', error);
    return { success: false, error: error.message };
  }
});

function getRoleplaySystem() {
  const { RoleplaySystem } = require('../../dist-main/main/features/narrative/roleplay-system');
  return new RoleplaySystem(db);
}

function getRoleplayProgression() {
  const { RoleplayProgression } = require('../../dist-main/main/features/narrative/roleplay-progression');
  return new RoleplayProgression(db);
}

function getRoleplaySkills() {
  const { RoleplaySkills } = require('../../dist-main/main/features/narrative/roleplay-skills');
  return new RoleplaySkills(db);
}

function getRoleplayConditions() {
  const { RoleplayConditions } = require('../../dist-main/main/features/narrative/roleplay-conditions');
  return new RoleplayConditions(db);
}

function getRulesPackager() {
  const { RoleplayRulesPackager } = require('../../dist-main/main/features/narrative/roleplay-rules-package');
  return new RoleplayRulesPackager(db);
}

function getNarrativeStateSystem() {
  const { NarrativeStateSystem } = require('../../dist-main/main/features/narrative/narrative-state');
  return new NarrativeStateSystem(db);
}

function getNarrativeEntitySystem() {
  const { NarrativeEntitySystem } = require('../../dist-main/main/features/narrative/narrative-entities');
  return new NarrativeEntitySystem(db);
}

function getCalendarService() {
  return require('./features/worldbuild/calendar-service');
}

ipcMain.handle('get-roleplay-configuration', async (event, { workspaceId } = {}) => {
  try {
    const roleplay = getRoleplaySystem();
    const settings = roleplay.getSettings(workspaceId);
    if (settings.autoApplyAll) {
      const { drainApplyEverything } = require('../../dist-main/main/features/narrative/apply-everything');
      drainApplyEverything(db, workspaceId, { entitiesStore, backlog: true });
    }
    const progression = getRoleplayProgression();
    const skills = getRoleplaySkills();
    const calendarService = getCalendarService();
    return {
      success: true,
      settings,
      progression: { ...progression.getSettings(workspaceId), progressingIds: progression.progressingIds(workspaceId) },
      traits: progression.listTraits(workspaceId),
      progressChanges: progression.listChanges(workspaceId),
      skills: { ...skills.getSettings(workspaceId), learningIds: skills.learningIds(workspaceId), catalog: skills.listSkills(workspaceId) },
      skillChanges: skills.listChanges(workspaceId),
      conditions: {
        ...getRoleplayConditions().getSettings(workspaceId),
        catalog: getRoleplayConditions().listDefinitions(workspaceId),
        active: getRoleplayConditions().listActive(workspaceId)
      },
      conditionChanges: getRoleplayConditions().listChanges(workspaceId),
      calendar: calendarService.getCalendar(db, workspaceId),
      clock: calendarService.getRoleplayClock(db, workspaceId),
      timeMatrix: calendarService.getTimeMatrix(db, workspaceId),
      definitions: roleplay.listDefinitions(workspaceId),
      assignments: roleplay.listAssignments(workspaceId),
      scene: roleplay.getScene(workspaceId),
      changes: roleplay.listChanges(workspaceId),
      sceneChanges: roleplay.listSceneChanges(workspaceId),
      inventoryChanges: roleplay.listInventoryChanges(workspaceId),
      entityChanges: getNarrativeEntitySystem().listChanges(workspaceId),
      narrativeEvents: getNarrativeStateSystem().listEvents(workspaceId),
      recentTurnFrames: calendarService.listRecentMessageFrames(db, workspaceId, 50),
      narrativeMetrics: getNarrativeStateSystem().listMetrics(workspaceId, 50),
      narrativeJobs: getNarrativeStateSystem().listJobs(workspaceId, 50),
      stalledStoryJobs: getNarrativeStateSystem().listStalledStories(workspaceId)
        .map(job => ({ originId: job.originId, error: job.error, attempts: job.attempts })),
      pendingNarrativeTurn: resolveAiEngineRole(ROLE_IDS.NARRATIVE_STATE).executor
        ? findPendingNarrativeTurn(db, workspaceId)
        : null
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Skill, rank and attribute names travel with the rows, so the overview needs no Roleplay setup of its own.
ipcMain.handle('list-world-changes', async (event, { workspaceId, limit } = {}) => {
  try {
    const changes = worldChanges.listWorldChanges(db, workspaceId, { limit });
    const skills = changes.some(change => change.kind === 'skill') ? getRoleplaySkills() : null;
    const skillNames = new Map((skills?.listSkills(workspaceId) || []).map(skill => [skill.id, skill.name]));
    const ranks = skills?.getSettings(workspaceId).config.ranks || [];
    const traitNames = changes.some(change => change.kind === 'progress' && change.detail.traitId)
      ? new Map(getRoleplayProgression().listTraits(workspaceId).map(trait => [trait.id, trait.name]))
      : new Map();
    return {
      success: true,
      changes: changes.map(change => {
        if (change.kind === 'skill') return { ...change, detail: { ...change.detail, skillName: skillNames.get(change.detail.skillId) || null, ranks } };
        if (change.kind === 'progress') return { ...change, detail: { ...change.detail, traitName: traitNames.get(change.detail.traitId) || null } };
        return change;
      })
    };
  } catch (error) {
    console.error('[list-world-changes] failed:', error);
    return { success: false, error: error.message, changes: [] };
  }
});

ipcMain.handle('get-world-calendar', async (event, { workspaceId } = {}) => {
  try {
    const calendarService = getCalendarService();
    return {
      success: true,
      calendar: calendarService.getCalendar(db, workspaceId),
      clock: calendarService.getRoleplayClock(db, workspaceId)
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('save-world-calendar', async (event, { workspaceId, calendar, resolutions } = {}) => {
  try {
    return { success: true, ...getCalendarService().saveCalendar(db, workspaceId, calendar, resolutions) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-world-calendar-entries', async (event, { workspaceId, year, month, eraId } = {}) => {
  try {
    return {
      success: true,
      ...getCalendarService().getCalendarEntries(db, workspaceId, year, month, eraId)
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('save-roleplay-clock', async (event, { workspaceId, position } = {}) => {
  try {
    const clock = getCalendarService().saveRoleplayClock(db, workspaceId, position);
    event.sender.send('roleplay-resource-changes', { workspaceId, changes: [{ kind: 'time', clock }] });
    return { success: true, clock };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('save-roleplay-time-matrix', async (event, { workspaceId, matrix } = {}) => {
  try {
    return { success: true, matrix: getCalendarService().saveTimeMatrix(db, workspaceId, matrix) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('get-roleplay-message-frames', async (event, { workspaceId, originIds } = {}) => {
  try {
    return {
      success: true,
      frames: getCalendarService().getMessageFrames(db, workspaceId, originIds)
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('save-roleplay-settings', async (event, { workspaceId, settings } = {}) => {
  try {
    const roleplay = getRoleplaySystem();
    const before = roleplay.getSettings(workspaceId);
    const saved = roleplay.saveSettings(workspaceId, settings);
    let report;
    if (!before.autoApplyAll && saved.autoApplyAll) {
      const { drainApplyEverything } = require('../../dist-main/main/features/narrative/apply-everything');
      report = drainApplyEverything(db, workspaceId, { entitiesStore, backlog: true });
    }
    return { success: true, settings: saved, applyEverything: report };
  }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('save-roleplay-resource-definition', async (event, { workspaceId, definition } = {}) => {
  try { return { success: true, definition: getRoleplaySystem().saveDefinition(workspaceId, definition) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('delete-roleplay-resource-definition', async (event, { workspaceId, definitionId } = {}) => {
  try { getRoleplaySystem().deleteDefinition(workspaceId, definitionId); return { success: true }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-resource-value', async (event, payload = {}) => {
  try {
    getRoleplaySystem().setTargetValue(payload.workspaceId, payload.definitionId, payload.targetType, payload.targetId, payload.value);
    return { success: true };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-resource-values', async (event, payload = {}) => {
  try {
    getRoleplaySystem().setTargetValues(payload.workspaceId, payload.definitionId, payload.targetType, payload.targetIds, payload.value);
    return { success: true };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('list-roleplay-resource-holders', async (event, { workspaceId, definitionId } = {}) => {
  try { return { success: true, ...getRoleplaySystem().listHolders(workspaceId, definitionId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('remove-roleplay-resource-value', async (event, payload = {}) => {
  try {
    getRoleplaySystem().removeTargetValue(payload.workspaceId, payload.definitionId, payload.targetType, payload.targetId);
    return { success: true };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('save-roleplay-scene', async (event, { workspaceId, patch } = {}) => {
  try { return { success: true, scene: getRoleplaySystem().saveScene(workspaceId, patch, { keepCast: true }) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('apply-roleplay-scene-change', async (event, { workspaceId, patch } = {}) => {
  try {
    const roleplay = getRoleplaySystem();
    const change = roleplay.proposeSceneChange({
      id: crypto.randomUUID(),
      workspaceId,
      patch,
      source: 'manual',
      provenanceId: 'roleplay-quick-panel'
    });
    return { success: true, change, scene: roleplay.getScene(workspaceId) };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('get-roleplay-inventory', async (event, { workspaceId, entityId } = {}) => {
  try { return { success: true, inventory: getRoleplaySystem().listInventory(workspaceId, entityId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-equipped', async (event, { workspaceId, entityId, itemId, equipped } = {}) => {
  try {
    const roleplay = getRoleplaySystem();
    const change = roleplay.proposeInventoryChange({
      id: crypto.randomUUID(),
      workspaceId,
      patch: { itemId, holderId: entityId, equipped: Boolean(equipped) },
      source: 'manual',
      provenanceId: 'roleplay-quick-panel'
    });
    event.sender.send('roleplay-resource-changes', { workspaceId, changes: [{ kind: 'inventory', ...change }] });
    return {
      success: true,
      change,
      inventory: roleplay.listInventory(workspaceId, entityId)
    };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('apply-roleplay-inventory-change', async (event, { workspaceId, patch } = {}) => {
  try {
    const change = getRoleplaySystem().proposeInventoryChange({
      id: crypto.randomUUID(),
      workspaceId,
      patch,
      source: 'manual',
      provenanceId: 'roleplay-quick-panel'
    });
    event.sender.send('roleplay-resource-changes', { workspaceId, changes: [{ kind: 'inventory', ...change }] });
    return { success: true, change };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('get-roleplay-location-background', async (event, { workspaceId, locationId } = {}) => {
  try {
    if (!locationId) return { success: true, background: null };
    return { success: true, background: withBackground(workspaceId, getRoleplaySystem().getLocationBackground(workspaceId, locationId)) };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-location-background', async (event, { workspaceId, locationId, imagePath } = {}) => {
  try {
    const background = withBackground(workspaceId, getRoleplaySystem().setLocationBackground(workspaceId, locationId, imagePath ? entityImages.toStored(imagePath) : null));
    entityImages.sweep();
    return { success: true, background };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('upload-roleplay-location-background', async (event, { workspaceId, locationId, filePath, fileName } = {}) => {
  try {
    if (!workspaceId || !locationId || !filePath || !fs.existsSync(filePath)) {
      throw new Error('A valid Location background image is required.');
    }
    void fileName;
    const stored = entityImages.importImage({ workspaceId, entityId: locationId, kind: 'background', sourcePath: filePath });
    getRoleplaySystem().setLocationBackground(workspaceId, locationId, stored);
    entityImages.setBackgroundFocus(workspaceId, locationId, null);
    entityImages.sweep();
    return { success: true, background: withBackground(workspaceId, getRoleplaySystem().getLocationBackground(workspaceId, locationId)) };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-location-background-focus', async (event, { workspaceId, locationId, focus } = {}) => {
  try {
    entityImages.setBackgroundFocus(workspaceId, locationId, focus || null);
    return { success: true, background: withBackground(workspaceId, getRoleplaySystem().getLocationBackground(workspaceId, locationId)) };
  } catch (error) { return { success: false, error: error.message }; }
});

// Character portraits: kept apart from entity data so the path never reaches a prompt.
ipcMain.handle('list-entity-portraits', async (event, { workspaceId } = {}) => {
  try { return { success: true, portraits: entityImages.listPortraits(workspaceId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-entity-portrait', async (event, { workspaceId, entityId, filePath = null, focus } = {}) => {
  try {
    const entity = entitiesStore.getEntity(entityId);
    if (!entity || entity.workspaceId !== workspaceId) throw new Error('This entity no longer exists.');
    return { success: true, portrait: entityImages.setPortrait({ workspaceId, entityId, sourcePath: filePath, focus }) };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('remove-entity-portrait', async (event, { workspaceId, entityId } = {}) => {
  try { entityImages.removePortrait(workspaceId, entityId); return { success: true }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('get-roleplay-entity-resources', async (event, { workspaceId, entityId } = {}) => {
  try { return { success: true, resources: getRoleplaySystem().listEntityResources(workspaceId, entityId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('change-roleplay-resource', async (event, payload = {}) => {
  try { return { success: true, change: getRoleplaySystem().proposeChange(payload) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('resolve-roleplay-resource-change', async (event, { workspaceId, changeId, decision } = {}) => {
  try { return { success: true, change: getRoleplaySystem().resolveChange(workspaceId, changeId, decision) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('save-roleplay-progression', async (event, { workspaceId, mode, config } = {}) => {
  try { return { success: true, progression: getRoleplayProgression().saveSettings(workspaceId, { mode, config }), traits: getRoleplayProgression().listTraits(workspaceId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-progression-members', async (event, { workspaceId, members } = {}) => {
  try { return { success: true, progression: getRoleplayProgression().setMembers(workspaceId, Array.isArray(members) ? members : []) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('save-roleplay-trait', async (event, { workspaceId, trait } = {}) => {
  try { return { success: true, trait: getRoleplayProgression().saveTrait(workspaceId, trait || {}) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('delete-roleplay-trait', async (event, { workspaceId, traitId } = {}) => {
  try { getRoleplayProgression().deleteTrait(workspaceId, traitId); return { success: true }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('get-roleplay-entity-progress', async (event, { workspaceId, entityId } = {}) => {
  try { return { success: true, progress: getRoleplayProgression().getEntityProgress(workspaceId, entityId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-entity-progress', async (event, { workspaceId, entityId, kind, traitId, value } = {}) => {
  try {
    const progress = getRoleplayProgression().setEntityValue(workspaceId, entityId, { kind, traitId, value });
    event.sender.send('roleplay-resource-changes', { workspaceId, changes: [{ kind: 'progress', entityId }] });
    return { success: true, progress };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('get-roleplay-race-progress', async (event, { workspaceId, raceId } = {}) => {
  try { return { success: true, values: getRoleplayProgression().listRaceValues(workspaceId, raceId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-race-progress', async (event, { workspaceId, raceId, traitId, value } = {}) => {
  try {
    getRoleplayProgression().setRaceValue(workspaceId, raceId, traitId, value === null || value === '' ? null : Number(value));
    return { success: true, values: getRoleplayProgression().listRaceValues(workspaceId, raceId) };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('resolve-roleplay-progress-change', async (event, { workspaceId, changeId, decision } = {}) => {
  try { return { success: true, change: getRoleplayProgression().resolveChange(workspaceId, changeId, decision) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('save-roleplay-skill-settings', async (event, { workspaceId, enabled, config } = {}) => {
  try { return { success: true, skills: getRoleplaySkills().saveSettings(workspaceId, { enabled, config }) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-skill-members', async (event, { workspaceId, members } = {}) => {
  try { return { success: true, skills: getRoleplaySkills().setMembers(workspaceId, Array.isArray(members) ? members : []) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('save-roleplay-skill', async (event, { workspaceId, skill } = {}) => {
  try { return { success: true, skill: getRoleplaySkills().saveSkill(workspaceId, skill || {}) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('delete-roleplay-skill', async (event, { workspaceId, skillId } = {}) => {
  try { getRoleplaySkills().deleteSkill(workspaceId, skillId); return { success: true }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('get-roleplay-entity-skills', async (event, { workspaceId, entityId } = {}) => {
  try { return { success: true, skills: getRoleplaySkills().getEntitySkills(workspaceId, entityId) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-entity-skill', async (event, { workspaceId, entityId, skillId, rank } = {}) => {
  try {
    const skills = getRoleplaySkills().setEntitySkill(workspaceId, entityId, skillId, rank === null || rank === undefined ? null : Number(rank));
    event.sender.send('roleplay-resource-changes', { workspaceId, changes: [{ kind: 'skill', entityId }] });
    return { success: true, skills };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('resolve-roleplay-skill-change', async (event, { workspaceId, changeId, decision } = {}) => {
  try { return { success: true, change: getRoleplaySkills().resolveChange(workspaceId, changeId, decision) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('save-roleplay-condition-settings', async (event, { workspaceId, ...patch } = {}) => {
  try { return { success: true, settings: getRoleplayConditions().saveSettings(workspaceId, patch) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('save-roleplay-condition', async (event, { workspaceId, condition } = {}) => {
  try { return { success: true, condition: getRoleplayConditions().saveDefinition(workspaceId, condition || {}) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('delete-roleplay-condition', async (event, { workspaceId, conditionId } = {}) => {
  try { getRoleplayConditions().deleteDefinition(workspaceId, conditionId); return { success: true }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('list-roleplay-entity-conditions', async (event, { workspaceId, entityId } = {}) => {
  try {
    const conditions = getRoleplayConditions();
    return {
      success: true,
      enabled: conditions.getSettings(workspaceId).enabled,
      catalog: conditions.listDefinitions(workspaceId).filter(condition => condition.status === 'confirmed'),
      active: conditions.listActive(workspaceId, [entityId])
    };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('set-roleplay-entity-condition', async (event, { workspaceId, entityId, conditionId, active } = {}) => {
  try {
    const { roleplayClockLabel } = require('./workflow-runner');
    const conditions = getRoleplayConditions().setActive(workspaceId, entityId, conditionId, Boolean(active), roleplayClockLabel(workspaceId));
    event.sender.send('roleplay-resource-changes', { workspaceId, changes: [{ kind: 'condition', entityId }] });
    return { success: true, active: conditions };
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('resolve-roleplay-condition-change', async (event, { workspaceId, changeId, decision } = {}) => {
  try { return { success: true, change: getRoleplayConditions().resolveChange(workspaceId, changeId, decision) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('close-roleplay-scene', async (event, { workspaceId } = {}) => {
  try {
    const { closeRoleplayScene } = require('./workflow-runner');
    const result = await closeRoleplayScene(workspaceId);
    if (result.success && result.proposals) event.sender.send('roleplay-resource-changes', { workspaceId, changes: [{ kind: 'progress' }] });
    return result;
  } catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('get-roleplay-entity-history', async (event, { workspaceId, entityId, limit } = {}) => {
  try { return { success: true, history: getRoleplayProgression().listHistory(workspaceId, entityId, limit) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('resolve-roleplay-scene-change', async (event, { workspaceId, changeId, decision } = {}) => {
  try { return { success: true, change: getRoleplaySystem().resolveSceneChange(workspaceId, changeId, decision) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('resolve-roleplay-inventory-change', async (event, { workspaceId, changeId, decision } = {}) => {
  try { return { success: true, change: getRoleplaySystem().resolveInventoryChange(workspaceId, changeId, decision) }; }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('resolve-roleplay-entity-change', async (event, { workspaceId, changeId, decision, classification } = {}) => {
  try {
    const system = getNarrativeEntitySystem();
    const pending = system.listChanges(workspaceId).find(item => item.id === changeId);
    const merge = decision === 'approved' && pending?.status === 'pending' && pending.identityUpdate?.mergeIntoId;
    if (merge) entitiesStore.mergeEntity(pending.identityUpdate.entityId, merge);
    const change = system.resolveChange(workspaceId, changeId, decision, classification);
    if (decision === 'approved' && change.status === 'applied' && change.createdEntity) {
      getRoleplaySystem().placeApprovedEntity(workspaceId, { entityId: change.entityId, presence: change.proposal?.scenePresence, provenanceId: change.provenanceId });
    }
    return { success: true, change };
  }
  catch (error) { return { success: false, error: error.message }; }
});

ipcMain.handle('resolve-narrative-state-event', async (event, { workspaceId, eventId, decision } = {}) => {
  try {
    return { success: true, event: getNarrativeStateSystem().resolveEvent(workspaceId, eventId, decision) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('resolve-narrative-state-operations', async (event, {
  workspaceId, eventId, approvedOperationIds = [], rejectedOperationIds = [],
} = {}) => {
  try {
    return {
      success: true,
      event: getNarrativeStateSystem().resolveEventOperations(workspaceId, eventId, {
        approvedOperationIds,
        rejectedOperationIds,
      }),
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('compact-narrative-state', async (event, { workspaceId, apply = false } = {}) => {
  try {
    const { NarrativeMaintenance } = require('../../dist-main/main/features/narrative/narrative-maintenance');
    const maintenance = new NarrativeMaintenance(db);
    return { success: true, report: apply ? maintenance.compact(workspaceId) : maintenance.preview(workspaceId) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('defer-narrative-state-turn', async (event, { workspaceId, originId } = {}) => {
  try {
    const { deferNarrativeStateTurn } = require('./workflow-runner');
    return { success: true, debugNotice: deferNarrativeStateTurn(workspaceId, originId) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('reprocess-narrative-state-turn', async (event, { workspaceId, originId } = {}) => {
  try {
    const { reprocessNarrativeStateTurn } = require('./workflow-runner');
    return { success: true, changes: await reprocessNarrativeStateTurn(workspaceId, originId) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Background images no saved workspace points to: a replaced one, or one picked and then cancelled.
function removeUnusedBackgrounds(chatId, keep) {
  const chatDir = path.join(chatsDir, chatId);
  if (!fs.existsSync(chatDir)) return;
  const kept = keep ? path.basename(keep) : null;
  for (const file of fs.readdirSync(chatDir)) {
    if (file.startsWith('bg_image_') && file !== kept) {
      try { fs.unlinkSync(path.join(chatDir, file)); } catch { /* still in use or already gone */ }
    }
  }
}

// Memory blocks, knowledge files and the summary marker belong to the main process once a
// workspace exists: they change through their own handlers, never through this snapshot.
ipcMain.handle('save-chat', async (event, chat) => {
  try {
    const exists = db.prepare('SELECT id, maxContext, syncToCloud FROM chats WHERE id = ?').get(chat.id);
    const backdropOpacityDefault = chat.backdropOpacity ?? 75;
    const incomingKb = exists ? [] : parseFiles(chat.knowledgeFiles);
    const newKbStr = JSON.stringify(incomingKb);

    if (exists) {
      const oldSyncToCloud = exists.syncToCloud ?? 0;
      const newSyncToCloud = chat.syncToCloud ?? 0;

      const update = db.prepare(`
        UPDATE chats SET
          title = ?, description = ?, updatedAt = ?, isPinned = ?, maxContext = ?,
          archiveThreshold = ?, activeProfiles = ?, activeWorkflows = ?,
          backgroundImage = ?, backdropOpacity = ?, userBubbleOpacity = ?, aiBubbleOpacity = ?,
          pinnedFiles = ?, autoSummarize = ?, showContextBar = ?,
          wdContextWindow = ?, wdLastChannel = ?, wdUseChatHistory = ?, syncToCloud = ?,
          chatReadsRoleplay = ?, chatRoleplayShare = ?, chatRoleplaySummaries = ?,
          wdHistorySource = ?, wdHistoryShare = ?, wdHistorySplit = ?, wdHistorySummaries = ?
        WHERE id = ?
      `);

      update.run(
        chat.title,
        chat.description || '',
        chat.updatedAt || Date.now(),
        chat.isPinned ? 1 : 0,
        chat.maxContext == null
          ? normalizeMaxApiPayload(exists.maxContext)
          : normalizeMaxApiPayload(chat.maxContext),
        chat.archiveThreshold ?? 60000,
        typeof chat.activeProfiles === 'string' ? chat.activeProfiles : JSON.stringify(chat.activeProfiles || []),
        typeof chat.activeWorkflows === 'string' ? chat.activeWorkflows : JSON.stringify(chat.activeWorkflows || []),
        chat.backgroundImage || '',
        backdropOpacityDefault,
        chat.userBubbleOpacity ?? 100,
        chat.aiBubbleOpacity ?? 0,
        typeof chat.pinnedFiles === 'string' ? chat.pinnedFiles : JSON.stringify(chat.pinnedFiles || []),
        chat.autoSummarize ?? 0,
        chat.showContextBar ?? 0,
        chat.wdContextWindow ?? 8192,
        chat.wdLastChannel || 'replacement',
        chat.wdUseChatHistory ?? 1,
        newSyncToCloud,
        chat.chatReadsRoleplay ?? 1,
        clampShare(chat.chatRoleplayShare, 30),
        chat.chatRoleplaySummaries ?? 1,
        DESK_SOURCES.includes(chat.wdHistorySource) ? chat.wdHistorySource : null,
        clampShare(chat.wdHistoryShare, 25),
        clampShare(chat.wdHistorySplit, 60),
        chat.wdHistorySummaries ?? 1,
        chat.id
      );

      if (oldSyncToCloud === 0 && newSyncToCloud === 1) {
        db.prepare('UPDATE messages SET last_modified = ? WHERE chatId = ?').run(Date.now(), chat.id);
        console.log(`[Sync Touch] Touched all messages for chat ${chat.id} to trigger sync push.`);
      }
    } else {
      const insert = db.prepare(`
        INSERT INTO chats (
          id, title, description, updatedAt, isPinned, maxContext, archiveThreshold, summarizedIndex,
          activeProfiles, activeWorkflows, backgroundImage, backdropOpacity, userBubbleOpacity, aiBubbleOpacity, memoryBlocks, knowledgeFiles, pinnedFiles, autoSummarize, showContextBar, wdContextWindow, wdLastChannel, wdUseChatHistory, syncToCloud
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      insert.run(
        chat.id,
        chat.title,
        chat.description || '',
        chat.updatedAt || Date.now(),
        chat.isPinned ? 1 : 0,
        normalizeMaxApiPayload(chat.maxContext),
        chat.archiveThreshold ?? 60000,
        chat.summarizedIndex ?? 0,
        typeof chat.activeProfiles === 'string' ? chat.activeProfiles : JSON.stringify(chat.activeProfiles || []),
        typeof chat.activeWorkflows === 'string' ? chat.activeWorkflows : JSON.stringify(chat.activeWorkflows || []),
        chat.backgroundImage || '',
        backdropOpacityDefault,
        chat.userBubbleOpacity ?? 100,
        chat.aiBubbleOpacity ?? 0,
        typeof chat.memoryBlocks === 'string' ? chat.memoryBlocks : JSON.stringify(chat.memoryBlocks || []),
        newKbStr,
        typeof chat.pinnedFiles === 'string' ? chat.pinnedFiles : JSON.stringify(chat.pinnedFiles || []),
        chat.autoSummarize ?? 0,
        chat.showContextBar ?? 0,
        chat.wdContextWindow ?? 8192,
        chat.wdLastChannel || 'replacement',
        chat.wdUseChatHistory ?? 1,
        chat.syncToCloud ?? 0
      );
    }

    removeUnusedBackgrounds(chat.id, chat.backgroundImage || '');

    if (!exists && ragIndexSignature(incomingKb) !== ragIndexSignature([])) {
      indexChatKnowledgeBase(event.sender, chat.id, incomingKb).catch(e => {
        console.error("Background chat indexing error:", e);
      });
    }
    getCalendarService().getCalendar(db, chat.id);

    return { success: true };
  } catch (e) {
    console.error("Error saving chat:", e);
    throw e;
  }
});

// changes = { remove, upsert, patch }; see applyKnowledgeFileChanges.
ipcMain.handle('update-chat-knowledge-files', async (event, { chatId, changes }) => {
  try {
    const row = db.prepare('SELECT knowledgeFiles FROM chats WHERE id = ?').get(chatId);
    if (!row) return { success: false, error: 'Workspace not found.' };
    const previous = parseFiles(row.knowledgeFiles);
    const next = carryIndexState(previous, applyKnowledgeFileChanges(previous, changes));
    db.prepare('UPDATE chats SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(next), chatId);
    if (ragIndexSignature(previous) !== ragIndexSignature(next)) {
      indexChatKnowledgeBase(event.sender, chatId, next).catch(e => {
        console.error("Background chat indexing error:", e);
      });
    }
    return { success: true, knowledgeFiles: next };
  } catch (e) {
    console.error('Error updating chat knowledge files:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('delete-chat', async (event, id) => {
  try {
    purgeWorkspace(db, id);
    entityImages.sweep();

    const chatFolder = path.join(chatsDir, id);
    if (fs.existsSync(chatFolder)) {
      fs.rmSync(chatFolder, { recursive: true, force: true });
    }

    return { success: true };
  } catch (e) {
    console.error("Error deleting chat:", e);
    throw e;
  }
});

ipcMain.handle('upload-chat-bg-image', async (event, { chatId, filePath, fileName }) => {
  try {
    // The previous image stays until the workspace is saved with the new one, so a
    // cancelled edit never leaves the workspace pointing at a deleted file.
    const chatDir = path.join(chatsDir, chatId);
    if (!fs.existsSync(chatDir)) fs.mkdirSync(chatDir, { recursive: true });
    const ext = fileName.includes('.') ? fileName.substring(fileName.lastIndexOf('.')) : '';
    const destBgName = `bg_image_${Date.now()}${ext}`;
    const destBgPath = path.join(chatDir, destBgName);
    if (filePath && fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, destBgPath);
    } else {
      throw new Error(`File path not found: ${filePath}`);
    }
    return destBgPath;
  } catch (e) {
    console.error("Error uploading chat background image:", e);
    throw e;
  }
});

ipcMain.handle('upload-chat-kb-file', async (event, { chatId, name, path: filePath, size }) => {
  try {
    const chatKbDir = path.join(chatsDir, chatId, 'KnowledgeBase');
    if (!fs.existsSync(chatKbDir)) {
      fs.mkdirSync(chatKbDir, { recursive: true });
    }
    const chatFilesDir = path.join(chatsDir, chatId, 'Files');
    if (!fs.existsSync(chatFilesDir)) {
      fs.mkdirSync(chatFilesDir, { recursive: true });
    }

    const destPath = path.join(chatKbDir, name);
    const filesDestPath = path.join(chatFilesDir, name);

    if (filePath && fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, destPath);
      fs.copyFileSync(filePath, filesDestPath);
    } else {
      throw new Error(`File path not found: ${filePath}`);
    }

    return {
      name,
      originalPath: filePath,
      internalPath: destPath,
      size
    };
  } catch (e) {
    console.error("Error uploading chat knowledge file:", e);
    throw e;
  }
});

ipcMain.handle('delete-chat-kb-file', async (event, { chatId, fileName }) => {
  try {
    const filePath = path.join(chatsDir, chatId, 'KnowledgeBase', fileName);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    const filesPath = path.join(chatsDir, chatId, 'Files', fileName);
    if (fs.existsSync(filesPath)) {
      fs.unlinkSync(filesPath);
    }

    deleteChunksFromDb(chatId, 'chat_kb', fileName);

    const chat = db.prepare('SELECT knowledgeFiles FROM chats WHERE id = ?').get(chatId);
    if (chat && chat.knowledgeFiles) {
      let knowledgeFiles = [];
      try {
        knowledgeFiles = typeof chat.knowledgeFiles === 'string'
          ? JSON.parse(chat.knowledgeFiles)
          : (chat.knowledgeFiles || []);
      } catch (err) { }
      const updatedFiles = knowledgeFiles.filter(f => f.name !== fileName);
      db.prepare('UPDATE chats SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(updatedFiles), chatId);
    }

    return { success: true };
  } catch (e) {
    console.error("Error deleting chat knowledge file:", e);
    throw e;
  }
});

ipcMain.handle('get-chat-files', async (event, chatId) => {
  try {
    const filesDir = path.join(chatsDir, chatId, 'Files');
    if (!fs.existsSync(filesDir)) return [];
    const files = fs.readdirSync(filesDir);
    return files.map(file => {
      const filePath = path.join(filesDir, file);
      const stats = fs.statSync(filePath);
      return {
        name: file,
        size: stats.size,
        path: filePath
      };
    });
  } catch (e) {
    console.error("Error reading chat files:", e);
    return [];
  }
});


// Excludes the debug record: it can be megabytes per older message and this list reloads often.
ipcMain.handle('get-chat-messages', async (event, chatId, thread) => {
  try {
    const rows = db.prepare(
      'SELECT id, chatId, thread, role, content, aiName, aiColor, attachedFiles, alternatives, excluded, createdAt, last_modified FROM messages WHERE chatId = ? AND thread = ? ORDER BY createdAt ASC, id ASC'
    ).all(chatId, normalizeThread(thread));
    return rows.map(r => ({
      ...r,
      attachedFiles: JSON.parse(r.attachedFiles || '[]')
    }));
  } catch (e) {
    console.error("Error loading chat messages:", e);
    return [];
  }
});

ipcMain.handle('update-entity-link', async (event, { linkId, fields } = {}) => {
  try {
    const result = entitiesStore.updateLink(linkId, fields || {});
    return { success: true, ...result };
  } catch (e) {
    console.error('[update-entity-link] failed:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-searchable-file-tag-summary', async (event, { chatId, source }) => {
  try {
    const scope = [chatId, source];
    const chunks = db.prepare("SELECT COUNT(*) AS count FROM knowledge_chunks WHERE ownerId = ? AND ownerType = 'chat_kb' AND source = ?").get(...scope).count;
    const rows = db.prepare(`
      SELECT ct.tag, ct.entity, ct.manual, COALESCE(e.canonicalName, ct.entity) AS value, COUNT(*) AS count
      FROM chunk_tags ct
      JOIN knowledge_chunks kc ON kc.id = ct.chunkId
      LEFT JOIN entities e ON e.id = ct.entity
      WHERE kc.ownerId = ? AND kc.ownerType = 'chat_kb' AND kc.source = ?
      GROUP BY ct.tag, ct.entity, ct.manual, value
      ORDER BY count DESC, value COLLATE NOCASE
    `).all(...scope);
    return { success: true, chunks, tags: rows };
  } catch (e) {
    return { success: false, error: e.message, chunks: 0, tags: [] };
  }
});

ipcMain.handle('apply-searchable-file-tag', async (event, { chatId, source, action, kind, value }) => {
  try {
    const chunkIds = db.prepare("SELECT id FROM knowledge_chunks WHERE ownerId = ? AND ownerType = 'chat_kb' AND source = ?").all(chatId, source).map(row => row.id);
    if (!chunkIds.length) return { success: true, affected: 0 };
    if (!['add', 'remove'].includes(action) || !['keyword', 'entity'].includes(kind)) throw new Error('Invalid tag operation');
    let affected = 0;
    db.transaction(() => {
      if (kind === 'keyword') {
        const tag = String(value || '').trim().toLowerCase();
        if (!tag) throw new Error('Tag is required');
        const normalized = tag.startsWith('#') ? tag : `#${tag}`;
        if (action === 'add') {
          const insert = db.prepare('INSERT OR IGNORE INTO chunk_tags (chunkId, tag, entity, manual) VALUES (?, ?, NULL, 1)');
          for (const id of chunkIds) affected += insert.run(id, normalized).changes;
        } else {
          const remove = db.prepare('DELETE FROM chunk_tags WHERE chunkId = ? AND tag = ? AND entity IS NULL AND manual = 1');
          for (const id of chunkIds) affected += remove.run(id, normalized).changes;
        }
      } else {
        const entity = entitiesStore.getEntity(value);
        if (!entity) throw new Error('Entity not found');
        if (action === 'add') {
          const promote = db.prepare('UPDATE chunk_tags SET manual = 1 WHERE chunkId = ? AND tag = ? AND entity = ?');
          const insert = db.prepare('INSERT OR IGNORE INTO chunk_tags (chunkId, tag, entity, manual) VALUES (?, ?, ?, 1)');
          for (const id of chunkIds) {
            affected += promote.run(id, entity.type, entity.id).changes;
            affected += insert.run(id, entity.type, entity.id).changes;
          }
        } else {
          const automatic = db.prepare('SELECT 1 FROM chunk_tags WHERE chunkId = ? AND tag = ? AND entity = ? AND (manual IS NULL OR manual = 0)');
          const suppress = db.prepare('INSERT OR IGNORE INTO chunk_tag_suppressions (chunkId, tag, entity) VALUES (?, ?, ?)');
          const remove = db.prepare('DELETE FROM chunk_tags WHERE chunkId = ? AND tag = ? AND entity = ?');
          for (const id of chunkIds) {
            if (automatic.get(id, entity.type, entity.id)) suppress.run(id, entity.type, entity.id);
            affected += remove.run(id, entity.type, entity.id).changes;
          }
        }
      }
    })();
    return { success: true, affected };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-world-index-status', async (event, { chatId, tier }) => {
  try {
    return { success: true, status: getWorldIndexStatus(chatId, tier) };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-world-index-errors', async (event, { chatId }) => {
  try {
    return { success: true, errors: getWorldIndexErrors(chatId) };
  } catch (e) {
    return { success: false, error: e.message, errors: [] };
  }
});

ipcMain.handle('dismiss-world-index-error', async (event, { runId }) => {
  try {
    db.prepare('UPDATE world_index_runs SET dismissedAt = ? WHERE id = ?').run(Date.now(), runId);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-world-index-taggable-chunks', async (event, { chatId, tier }) => {
  try {
    const scope = worldIndexScope(tier);
    const chunks = db.prepare(`
      SELECT kc.id, kc.source, kc.text, wis.status AS worldIndexStatus
      FROM knowledge_chunks kc
      LEFT JOIN world_index_chunk_status wis ON wis.chunkId = kc.id
      WHERE kc.ownerId = ? AND kc.ownerType = ? ${scope.sourceClause}
      ORDER BY kc.createdAt ASC, kc.rowid ASC
    `).all(chatId, scope.ownerType);
    return { success: true, chunks };
  } catch (e) {
    return { success: false, error: e.message, chunks: [] };
  }
});

ipcMain.handle('start-world-index-tagging', async (event, { chatId, tier = 'archive', full = false, chunkIds = null }) => {
  const key = `${chatId}:${tier}`;
  const existing = worldIndexJobs.get(key);
  if (existing) return { success: true, started: false, status: getWorldIndexStatus(chatId, tier) };

  const runId = crypto.randomUUID();
  const initial = getWorldIndexStatus(chatId, tier);
  const startedAt = Date.now();
  const selectedCount = Array.isArray(chunkIds) ? [...new Set(chunkIds.filter(Boolean))].length : null;
  const state = { runId, mode: selectedCount !== null ? 'selected' : (full ? 'all' : 'new'), status: 'running', total: selectedCount ?? (full ? initial.total : initial.pending), processed: 0, tagged: 0, taggedChunks: 0, empty: 0, failed: 0, error: null, startedAt };
  const taggerConfig = resolveAiEngineRole(ROLE_IDS.TAGGER);
  if (!taggerConfig.executor) {
    db.prepare(`INSERT INTO world_index_runs (id, chatId, tier, mode, status, totalChunks, error, startedAt, completedAt)
                VALUES (?, ?, ?, ?, 'failed', 0, ?, ?, ?)`)
      .run(runId, chatId, tier, state.mode, taggerConfig.error || 'Tagger is disabled.', startedAt, startedAt);
    const status = getWorldIndexStatus(chatId, tier);
    try { event.sender.send('world-index-tagging-progress', { chatId, tier, status }); } catch (e) {}
    return { success: false, error: taggerConfig.error || 'Tagger is disabled.', status };
  }
  db.prepare(`INSERT INTO world_index_runs (id, chatId, tier, mode, status, totalChunks, startedAt)
              VALUES (?, ?, ?, ?, 'running', ?, ?)`)
    .run(runId, chatId, tier, state.mode, state.total, startedAt);
  worldIndexJobs.set(key, { state });

  const sendProgress = () => {
    try { event.sender.send('world-index-tagging-progress', { chatId, tier, status: getWorldIndexStatus(chatId, tier) }); } catch (e) {}
  };
  sendProgress();
  (async () => {
    try {
      const { backfillWorldIndex } = require('./workflow-runner');
      const result = await backfillWorldIndex(chatId, {
        tier,
        full,
        chunkIds,
        runId,
        progressCallback: (progress) => {
          Object.assign(state, progress);
          sendProgress();
        },
      });
      state.status = result.failed ? (result.processed ? 'partial' : 'failed') : 'completed';
      state.error = result.error || null;
      db.prepare(`UPDATE world_index_runs SET status = ?, processedChunks = ?, taggedChunks = ?, emptyChunks = ?, failedChunks = ?, error = ?, completedAt = ? WHERE id = ?`)
        .run(state.status, result.processed, result.taggedChunks, result.empty, result.failed, state.error, Date.now(), runId);
    } catch (e) {
      state.status = 'failed';
      state.error = e.message || String(e);
      db.prepare('UPDATE world_index_runs SET status = ?, error = ?, completedAt = ? WHERE id = ?')
        .run('failed', state.error, Date.now(), runId);
    } finally {
      worldIndexJobs.delete(key);
      sendProgress();
    }
  })();
  return { success: true, started: true, status: getWorldIndexStatus(chatId, tier) };
});

ipcMain.handle('list-entity-links', async (event, { workspaceId, relType } = {}) => {
  try {
    return { success: true, links: entitiesStore.listLinks({ workspaceId, relType: relType || null }) };
  } catch (e) {
    console.error('[list-entity-links] failed:', e);
    return { success: false, error: e.message, links: [] };
  }
});

ipcMain.handle('get-chat-message-page', async (event, { chatId, before, thread }) => {
  try {
    return getMessagePage(db, { chatId, before, thread });
  } catch (e) {
    console.error("Error loading chat message page:", e);
    return { messages: [], hasMore: false, oldestCursor: null };
  }
});

ipcMain.handle('get-message-debug-notice', async (event, messageId) => {
  try {
    return { success: true, debugNotice: getMessageDebugNotice(db, messageId) };
  } catch (e) {
    console.error('Error loading message diagnostics:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('save-message', async (event, message) => {
  try {
    const insert = db.prepare(`
      INSERT OR REPLACE INTO messages (id, chatId, role, content, aiName, aiColor, debugNotice, attachedFiles, createdAt, thread)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // A message saved again keeps its conversation unless the caller names one.
    const thread = message.thread ? normalizeThread(message.thread) : (messageThread(db, message.id) || 'chat');
    insert.run(
      message.id,
      message.chatId,
      message.role,
      message.content,
      message.aiName || '',
      message.aiColor || '',
      debugNoticeToSave(db, message),
      typeof message.attachedFiles === 'string' ? message.attachedFiles : JSON.stringify(message.attachedFiles || []),
      message.createdAt || Date.now(),
      thread
    );
    return { success: true };
  } catch (e) {
    console.error("Error saving message:", e);
    throw e;
  }
});

ipcMain.handle('delete-message', async (event, messageId, deleteAttachedFilesFromMemory) => {
  try {
    const asked = db.prepare("SELECT chatId, thread FROM messages WHERE id = ? AND role = 'user'").get(messageId);
    const newestAsked = asked && db.prepare("SELECT id FROM messages WHERE chatId = ? AND thread = ? AND role = 'user' ORDER BY createdAt DESC, id DESC LIMIT 1")
      .get(asked.chatId, asked.thread);
    if (newestAsked?.id === messageId) require('./workflow-runner').cancelGenerationFor(asked.chatId, asked.thread);
    const narrativeOrigin = db.prepare("SELECT chatId FROM messages WHERE id = ? AND role = 'ai'").get(messageId);
    if (narrativeOrigin) {
      getNarrativeEntitySystem().invalidateOrigin(narrativeOrigin.chatId, messageId, 'deleted');
      db.prepare('DELETE FROM roleplay_message_frames WHERE workspace_id = ? AND origin_id = ?')
        .run(narrativeOrigin.chatId, messageId);
      purgeDeadTurns(db, narrativeOrigin.chatId);
    }
    if (deleteAttachedFilesFromMemory) {
      const msgObj = db.prepare('SELECT chatId, attachedFiles FROM messages WHERE id = ?').get(messageId);
      if (msgObj && msgObj.attachedFiles) {
        let filesList = [];
        try {
          filesList = JSON.parse(msgObj.attachedFiles);
        } catch (err) { }

        if (Array.isArray(filesList) && filesList.length > 0) {
          const chatId = msgObj.chatId;
          const chat = db.prepare('SELECT knowledgeFiles FROM chats WHERE id = ?').get(chatId);
          let chatKbFiles = [];
          if (chat && chat.knowledgeFiles) {
            try {
              chatKbFiles = JSON.parse(chat.knowledgeFiles);
            } catch (err) { }
          }

          for (const file of filesList) {
            try {
              deleteChunksFromDb(chatId, 'chat_kb', file.name);

              const kbPath = path.join(chatsDir, chatId, 'KnowledgeBase', file.name);
              if (fs.existsSync(kbPath)) fs.unlinkSync(kbPath);

              const filesPath = path.join(chatsDir, chatId, 'Files', file.name);
              if (fs.existsSync(filesPath)) fs.unlinkSync(filesPath);

              const mediaPath = path.join(chatsDir, chatId, 'Media', file.name);
              if (fs.existsSync(mediaPath)) fs.unlinkSync(mediaPath);

              chatKbFiles = chatKbFiles.filter(f => f.name !== file.name);
            } catch (err) {
              console.error(`Error deleting attached file ${file.name} on message deletion:`, err);
            }
          }

          db.prepare('UPDATE chats SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(chatKbFiles), chatId);
        }
      }
    }

    const owner = db.prepare('SELECT chatId FROM messages WHERE id = ?').get(messageId);
    db.prepare('DELETE FROM messages WHERE id = ?').run(messageId);
    if (owner && owner.chatId) syncSummarizedIndex(db, owner.chatId);
    return { success: true };
  } catch (e) {
    console.error("Error deleting message:", e);
    throw e;
  }
});

ipcMain.handle('revert-chat-to-message', async (event, { chatId, messageId }) => {
  try {
    // Reverting only reaches the conversation the message is in.
    const thread = messageThread(db, messageId) || 'chat';
    const messages = db.prepare('SELECT id FROM messages WHERE chatId = ? AND thread = ? ORDER BY createdAt ASC, id ASC').all(chatId, thread);
    const targetIndex = messages.findIndex(m => m.id === messageId);
    if (targetIndex === -1) throw new Error("Message not found in this chat");

    const toDelete = messages.slice(targetIndex + 1);
    if (toDelete.length > 0) {
      const aiOrigins = db.prepare(`
        SELECT id FROM messages WHERE chatId = ? AND id IN (${toDelete.map(() => '?').join(',')}) AND role = 'ai'
        ORDER BY createdAt DESC
      `).all(chatId, ...toDelete.map(message => message.id));
      for (const origin of aiOrigins) getNarrativeEntitySystem().invalidateOrigin(chatId, origin.id, 'deleted');
      const deleteFrame = db.prepare('DELETE FROM roleplay_message_frames WHERE workspace_id = ? AND origin_id = ?');
      for (const origin of aiOrigins) deleteFrame.run(chatId, origin.id);
      const deleteStmt = db.prepare('DELETE FROM messages WHERE id = ?');
      const transaction = db.transaction((ids) => {
        for (const id of ids) {
          deleteStmt.run(id);
        }
      });
      transaction(toDelete.map(m => m.id));
      // The story state is already back where it was; what the removed turns wrote goes now.
      purgeDeadTurns(db, chatId);
      syncSummarizedIndex(db, chatId);
    }
    return { success: true };
  } catch (e) {
    console.error("Error reverting chat to message:", e);
    throw e;
  }
});

// What the archive window needs to open: the full history plus which messages
// are already covered, muted, or held back as recent context.
ipcMain.handle('get-archive-overview', async (event, { chatId, thread: requestedThread }) => {
  try {
    const thread = normalizeThread(requestedThread);
    const chat = db.prepare('SELECT memoryBlocks FROM chats WHERE id = ?').get(chatId);
    if (!chat) throw new Error("Chat not found");

    const blocks = threadSummaryBlocks(parseMemoryBlocks(chat.memoryBlocks), thread);
    const messages = db
      .prepare('SELECT id, role, content, aiName, aiColor, excluded, createdAt FROM messages WHERE chatId = ? AND thread = ? ORDER BY createdAt ASC, id ASC')
      .all(chatId, thread);
    const archivable = new Set(selectArchivableMessages(messages, blocks).map(m => m.id));
    const active = new Set(selectActiveMessages(messages, blocks).map(m => m.id));

    return {
      success: true,
      thread,
      archiveThreshold: readThreadState(db, chatId, thread).archiveThreshold,
      stats: coverageStats(messages, blocks),
      messages: messages.map(message => ({
        id: message.id,
        role: message.role,
        content: message.content,
        aiName: message.aiName || null,
        aiColor: message.aiColor || null,
        excluded: message.excluded === 1,
        // archived: a summary already holds it. reserved: still active but kept
        // out of this pass so the next reply keeps its immediate continuity.
        archived: !active.has(message.id) && message.excluded !== 1,
        archivable: archivable.has(message.id),
        // Held back by default for continuity, but the window may still offer it.
        reserved: active.has(message.id) && !archivable.has(message.id)
      }))
    };
  } catch (e) {
    console.error("Error building archive overview:", e);
    return { success: false, error: e.message };
  }
});

// Safe to call again for a failed or interrupted summary.
ipcMain.handle('finalize-summary-block', async (event, { chatId, blockId }) => {
  try {
    const { finalizeSummaryBlock } = require('./workflow-runner');
    const result = await finalizeSummaryBlock({
      chatId,
      blockId,
      onProgress: (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('summarization-progress', { chatId, blockId, ...progress });
      }
    });
    return result;
  } catch (e) {
    console.error("Error finalizing summary block:", e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('rebuild-chat-summary', async (event, { chatId, blockId }) => {
  try {
    const result = rebuildSummaryBlock(db, chatId, blockId);
    return { success: true, ...result };
  } catch (e) {
    console.error("Error rebuilding chat summary:", e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('reset-chat-summaries', async (event, { chatId, thread }) => {
  try {
    const result = resetSummaries(db, chatId, thread);
    return { success: true, ...result };
  } catch (e) {
    console.error("Error resetting chat summaries:", e);
    return { success: false, error: e.message };
  }
});

// Real weight of each summary: the tokens of the history it stores, not the
// length of the recap the summarizer wrote for the card.
ipcMain.handle('get-archive-token-totals', async (event, { chatId }) => {
  try {
    return { success: true, totals: archiveTokenTotals(db, chatId) };
  } catch (e) {
    console.error("Error reading archive token totals:", e);
    return { success: false, totals: {} };
  }
});

// Archiving keeps the rows, so summaries written before speaker details were copied
// can still read them from the live table.
ipcMain.handle('get-archived-message-details', async (event, { chatId, messageIds }) => {
  try {
    const ids = [...new Set((messageIds || []).map(String).filter(Boolean))];
    if (!ids.length) return { success: true, messages: [] };
    const placeholders = ids.map(() => '?').join(',');
    const messages = db
      .prepare(`SELECT id, aiName, aiColor, createdAt FROM messages WHERE chatId = ? AND id IN (${placeholders})`)
      .all(chatId, ...ids);
    return { success: true, messages };
  } catch (e) {
    console.error("Error reading archived message details:", e);
    return { success: false, messages: [] };
  }
});

// What a move between the Chat and the Roleplay would do, for the confirmation to show.
ipcMain.handle('plan-thread-move', async (event, { chatId, messageIds, toThread }) => {
  try {
    const target = normalizeThread(toThread);
    const scope = expandStoryMove(db, chatId, messageIds, target);
    const plan = planThreadMove(db, chatId, scope.ids, target);
    return { success: true, ...plan, takesBack: scope.takeBack.length, addedForStory: scope.added };
  } catch (e) {
    console.error('Error planning a conversation move:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('move-messages-to-thread', async (event, { chatId, messageIds, toThread }) => {
  try {
    const target = normalizeThread(toThread);
    const scope = expandStoryMove(db, chatId, messageIds, target);
    // Newest first, as a revert does, so each turn is taken back over the state the next one left.
    for (const originId of scope.takeBack) {
      getNarrativeEntitySystem().invalidateOrigin(chatId, originId, 'deleted');
      db.prepare('DELETE FROM roleplay_message_frames WHERE workspace_id = ? AND origin_id = ?').run(chatId, originId);
    }
    if (scope.takeBack.length) purgeDeadTurns(db, chatId);
    const result = moveMessagesToThread(db, chatId, scope.ids, target);
    return { success: true, ...result, takenBack: scope.takeBack.length };
  } catch (e) {
    console.error('Error moving messages between conversations:', e);
    return { success: false, error: e.message };
  }
});

// After a move: each summary that covers both conversations becomes one per side, reported like Summarize.
ipcMain.handle('split-mixed-summaries', async (event, { chatId, blockIds, profileId }) => {
  try {
    const { splitMixedSummary } = require('./workflow-runner');
    const results = [];
    for (const blockId of Array.isArray(blockIds) ? blockIds : []) {
      results.push(await splitMixedSummary({
        chatId, blockId, profileId,
        onProgress: (progress) => {
          if (!event.sender.isDestroyed()) event.sender.send('summarization-progress', { chatId, ...progress });
        }
      }));
    }
    return { success: results.every(result => result.success), results };
  } catch (e) {
    console.error('Error rebuilding mixed summaries:', e);
    return { success: false, error: e.message, results: [] };
  }
});

ipcMain.handle('set-messages-excluded', async (event, { chatId, messageIds, excluded }) => {
  try {
    const result = setMessagesExcluded(db, chatId, messageIds, excluded);
    return { success: true, ...result };
  } catch (e) {
    console.error("Error updating excluded messages:", e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('execute-summarization', async (event, { chatId, thread, selectedMessages, messageIds, excludedMessageIds, customTitle, profileId }) => {
  try {
    const { executeSummarizationInternal } = require('./workflow-runner');
    const result = await executeSummarizationInternal({
      chatId, thread, selectedMessages, messageIds, excludedMessageIds, customTitle, profileId,
      onProgress: (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('summarization-progress', { chatId, ...progress });
      }
    });
    return { success: true, ...result };
  } catch (e) {
    console.error("Error executing summarization:", e);
    return { success: false, message: e.message || 'Failed to execute summarization.' };
  }
});

// --- AGENT WORKFLOWS IPC HANDLERS ---
ipcMain.handle('get-workflows', async () => {
  try {
    const rows = db.prepare('SELECT * FROM workflows').all();
    return rows;
  } catch (e) {
    console.error("Error loading workflows:", e);
    return [];
  }
});

ipcMain.handle('save-workflow', async (event, workflow) => {
  try {
    const insert = db.prepare(`
      INSERT OR REPLACE INTO workflows (id, name, entryProfileId, steps)
      VALUES (?, ?, ?, ?)
    `);
    insert.run(
      workflow.id,
      workflow.name,
      workflow.entryProfileId,
      typeof workflow.steps === 'string' ? workflow.steps : JSON.stringify(workflow.steps || [])
    );
    return { success: true };
  } catch (e) {
    console.error("Error saving workflow:", e);
    throw e;
  }
});

ipcMain.handle('delete-workflow', async (event, id) => {
  try {
    db.prepare('DELETE FROM workflows WHERE id = ?').run(id);
    return { success: true };
  } catch (e) {
    console.error("Error deleting workflow:", e);
    throw e;
  }
});

ipcMain.handle('export-workflow', async (event, { workflow, exportKb }) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const saveResult = await dialog.showSaveDialog(win, {
      title: 'Export Workflow Package',
      defaultPath: `${workflow.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_workflow.klw`,
      filters: [{ name: 'Kallamo Workflow Package', extensions: ['klw'] }]
    });

    if (saveResult.canceled || !saveResult.filePath) {
      return { success: false, canceled: true };
    }

    event.sender.send('export-progress', { progress: 10, status: 'Initializing export container...' });
    const zip = new AdmZip();

    event.sender.send('export-progress', { progress: 20, status: 'Compiling workflow settings...' });
    zip.addFile('workflow.json', Buffer.from(JSON.stringify(workflow, null, 2), 'utf8'));

    event.sender.send('export-progress', { progress: 30, status: 'Gathering workflow AI profiles...' });
    let stepsList = [];
    try {
      stepsList = typeof workflow.steps === 'string' ? JSON.parse(workflow.steps) : (workflow.steps || []);
    } catch (e) {
      stepsList = [];
    }

    const profileIds = new Set();
    if (workflow.entryProfileId) profileIds.add(workflow.entryProfileId);
    stepsList.forEach(s => {
      if (s.profileId) profileIds.add(s.profileId);
    });

    const profilesList = [];
    const profileIdsArray = Array.from(profileIds);
    const totalProfiles = profileIdsArray.length;

    for (let idx = 0; idx < totalProfiles; idx++) {
      const pId = profileIdsArray[idx];
      const profile = db.prepare('SELECT * FROM writing_profiles WHERE id = ?').get(pId);
      if (profile) {
        profilesList.push({
          ...profile,
          apiProfileId: '',
          model: ''
        });

        if (exportKb) {
          const profileProgressPercent = Math.round(30 + ((idx / totalProfiles) * 50));
          event.sender.send('export-progress', {
            progress: profileProgressPercent,
            status: `Gathering knowledge base for profile: ${profile.name}...`
          });

          const manualBlocks = [];
          const chunks = db.prepare('SELECT id, source, text, vector, createdAt FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?').all(pId, 'profile_kb');
          chunks.forEach((v) => {
            if (v.id && (v.id.startsWith('mem_') || v.id.startsWith('manual_'))) {
              let cleanText = v.text || '';
              if (cleanText.startsWith('Document:') && cleanText.includes('\nContent: ')) {
                cleanText = cleanText.substring(cleanText.indexOf('\nContent: ') + 10);
              }
              let keywords = [];
              const tagsMatch = v.text ? v.text.match(/Tags: (.*)\n/) : null;
              if (tagsMatch && tagsMatch[1]) {
                keywords = tagsMatch[1].split(',').map(k => k.trim());
              }
              manualBlocks.push({
                source: v.source,
                text: cleanText,
                keywords: keywords
              });
            }
          });
          if (manualBlocks.length > 0) {
            zip.addFile(`manual_blocks_${pId}.json`, Buffer.from(JSON.stringify(manualBlocks, null, 2), 'utf8'));
          }

          if (profile.knowledgeFiles) {
            try {
              const fileList = JSON.parse(profile.knowledgeFiles);
              for (const file of fileList) {
                if (file.internalPath && fs.existsSync(file.internalPath)) {
                  zip.addLocalFile(file.internalPath, `files/${pId}`);
                }
              }
            } catch (err) {
              console.error(`Error packaging files for profile ${pId}:`, err);
            }
          }
        }
      }
    }

    zip.addFile('profiles.json', Buffer.from(JSON.stringify(profilesList, null, 2), 'utf8'));

    event.sender.send('export-progress', { progress: 85, status: 'Compressing and writing workflow package...' });
    zip.writeZip(saveResult.filePath);

    event.sender.send('export-progress', { progress: 100, status: 'Export completed successfully!' });
    return { success: true };
  } catch (e) {
    console.error("Error exporting workflow package:", e);
    throw e;
  }
});

ipcMain.handle('import-workflow', async (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const openResult = await dialog.showOpenDialog(win, {
      title: 'Import Workflow Package',
      filters: [{ name: 'Kallamo Workflow Package', extensions: ['klw'] }],
      properties: ['openFile']
    });

    if (openResult.canceled || openResult.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const filePath = openResult.filePaths[0];
    event.sender.send('import-progress', { progress: 10, status: 'Reading workflow package archive...' });
    const zip = new AdmZip(filePath);

    const workflowEntry = zip.getEntry('workflow.json');
    if (!workflowEntry) {
      throw new Error('Invalid package: workflow.json not found inside package.');
    }

    const workflowJson = zip.readAsText(workflowEntry);
    const importedWorkflow = JSON.parse(workflowJson);

    let newWorkflowId = importedWorkflow.id;
    let newWorkflowName = importedWorkflow.name;

    const wfIdExists = db.prepare('SELECT id FROM workflows WHERE id = ?').get(newWorkflowId);
    const wfNameExists = db.prepare('SELECT id FROM workflows WHERE name = ?').get(newWorkflowName);

    if (wfIdExists || wfNameExists) {
      newWorkflowId = 'wf_' + Math.random().toString(36).substr(2, 9);
      newWorkflowName = `${newWorkflowName} - Imported`;
    }

    const profilesEntry = zip.getEntry('profiles.json');
    const importedProfiles = profilesEntry ? JSON.parse(zip.readAsText(profilesEntry)) : [];

    const profileIdMap = new Map();
    const totalProfiles = importedProfiles.length;

    for (let idx = 0; idx < totalProfiles; idx++) {
      const profile = importedProfiles[idx];
      let newProfileId = profile.id;
      let newProfileName = profile.name;

      const pIdExists = db.prepare('SELECT id FROM writing_profiles WHERE id = ?').get(newProfileId);
      const pNameExists = db.prepare('SELECT id FROM writing_profiles WHERE name = ?').get(newProfileName);

      if (pIdExists || pNameExists) {
        newProfileId = 'profile_' + Math.random().toString(36).substr(2, 9);
        newProfileName = `${newProfileName} - Imported`;
      }

      profileIdMap.set(profile.id, newProfileId);

      profile.apiProfileId = '';
      profile.model = '';

      const knowledgeFilesMetadata = [];
      const kbDir = path.join(profilesDir, newProfileId, 'KnowledgeBase');

      const manualBlocksEntry = zip.getEntry(`manual_blocks_${profile.id}.json`);
      const filesPrefix = `files/${profile.id}/`;
      const filesEntries = zip.getEntries().filter(entry => entry.entryName.startsWith(filesPrefix) && !entry.isDirectory);

      if (manualBlocksEntry || filesEntries.length > 0) {
        if (!fs.existsSync(kbDir)) {
          fs.mkdirSync(kbDir, { recursive: true });
        }

        const totalFiles = filesEntries.length;
        for (let i = 0; i < totalFiles; i++) {
          const entry = filesEntries[i];
          const fileName = path.basename(entry.entryName);
          const destPath = path.join(kbDir, fileName);

          const contentBuffer = entry.getData();
          fs.writeFileSync(destPath, contentBuffer);

          knowledgeFilesMetadata.push({
            name: fileName,
            originalPath: '',
            internalPath: destPath,
            size: contentBuffer.length,
            strategy: 'full_context'
          });
        }

        if (manualBlocksEntry) {
          const manualBlocksText = zip.readAsText(manualBlocksEntry);
          const manualBlocks = JSON.parse(manualBlocksText);

          const totalBlocks = manualBlocks.length;
          for (let i = 0; i < totalBlocks; i++) {
            const block = manualBlocks[i];
            const newBlockId = `manual_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
            const cleanKeywords = Array.isArray(block.keywords)
              ? block.keywords.map(k => {
                const trimmed = k.trim().toLowerCase();
                return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
              }).filter(Boolean)
              : [];

            const vectors = await vectorizeChunks([block.text], block.source, null, cleanKeywords);
            const chunk = vectors[0] || null;
            if (chunk) {
              chunk.id = newBlockId;
              chunk.keywords = cleanKeywords;
              insertChunksToDb(newProfileId, 'profile_kb', [chunk]);
            }
          }
        }
      }

      event.sender.send('import-progress', {
        progress: Math.round(20 + ((idx / totalProfiles) * 60)),
        status: `Saving profile: ${newProfileName}...`
      });

      const insertProfile = db.prepare(`
        INSERT INTO writing_profiles (
          id, name, description, color, apiProfileId, model, temperature, maxTokens,
          systemPrompt, knowledgeFiles, manualMode, manualJson, isAgentic, agenticPrompt, agenticMaxTurns, syncToCloud
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      insertProfile.run(
        newProfileId,
        newProfileName,
        profile.description || '',
        profile.color || '#FBCB2D',
        '',
        '',
        profile.temperature ?? 0.7,
        profile.maxTokens ?? 2048,
        profile.systemPrompt || '',
        JSON.stringify(knowledgeFilesMetadata),
        profile.manualMode ? 1 : 0,
        profile.manualJson || '',
        profile.isAgentic ? 1 : 0,
        profile.agenticPrompt || '',
        profile.agenticMaxTurns ?? 3,
        profile.syncToCloud ?? 0
      );

      if (knowledgeFilesMetadata.length > 0) {
        indexProfileKnowledgeBase(event.sender, newProfileId, knowledgeFilesMetadata).catch(e => {
          console.error(`Background profile indexing error during workflow import for profile ${newProfileId}:`, e);
        });
      }
    }

    event.sender.send('import-progress', { progress: 90, status: 'Mapping and saving workflow steps...' });

    let stepsList = [];
    try {
      stepsList = typeof importedWorkflow.steps === 'string' ? JSON.parse(importedWorkflow.steps) : (importedWorkflow.steps || []);
    } catch (e) {
      stepsList = [];
    }

    const updatedSteps = stepsList.map(step => {
      const mappedProfileId = profileIdMap.get(step.profileId);
      return {
        ...step,
        profileId: mappedProfileId || step.profileId
      };
    });

    const mappedEntryProfileId = profileIdMap.get(importedWorkflow.entryProfileId) || importedWorkflow.entryProfileId;

    const insertWorkflow = db.prepare(`
      INSERT INTO workflows (id, name, entryProfileId, steps)
      VALUES (?, ?, ?, ?)
    `);

    insertWorkflow.run(
      newWorkflowId,
      newWorkflowName,
      mappedEntryProfileId,
      JSON.stringify(updatedSteps)
    );

    event.sender.send('import-progress', { progress: 100, status: 'Import completed successfully!' });
    return { success: true, workflow: { id: newWorkflowId, name: newWorkflowName } };
  } catch (e) {
    console.error("Error importing workflow package:", e);
    throw e;
  }
});

// --- SETTINGS IPC HANDLERS ---
ipcMain.handle('get-settings', async () => {
  try {
    const { withNormalizedRetrievalSettings } = require('../shared/retrieval-settings');
    const rowInterface = db.prepare("SELECT value FROM settings WHERE key = 'interface'").get();
    const rowAdvanced = db.prepare("SELECT value FROM settings WHERE key = 'advanced'").get();

    const defaultSettings = {
      interface: { fontFamily: 'sans', fontSize: 'medium', layout: 'bubbles', blur: true, accentColor: '#FBCB2D', codeTheme: 'github-dark', lineNumbers: false },
      advanced: { chunkSize: 500, similarity: 0.3, topKKB: 5, topKMemory: 8, executionDevice: 'cpu', ragDebug: false, agenticDebug: false, tokenDebug: false, narrativeStateDebug: false, archiveSummarization: true, promptCache: true, promptCacheContextPlacement: 'turn', systemOutputLanguage: 'English', taggerMode: 'inherit-system', summarizerMode: 'inherit-system', retrievalPlannerMode: 'profile', agenticGate: 'auto', agenticToolProtocol: 'auto', allowAiEntityCreation: true }
    };

    return {
      interface: rowInterface ? JSON.parse(rowInterface.value) : defaultSettings.interface,
      advanced: withNormalizedRetrievalSettings(rowAdvanced ? JSON.parse(rowAdvanced.value) : defaultSettings.advanced)
    };
  } catch (e) {
    console.error("Error reading settings from SQLite:", e);
    return null;
  }
});

ipcMain.handle('save-settings', async (event, settingsObj) => {
  try {
    const { withNormalizedRetrievalSettings } = require('../shared/retrieval-settings');
    const insert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    const before = readEmbeddingIndexState(db, LOCAL_EMBEDDING).identity;
    insert.run('interface', JSON.stringify(settingsObj.interface || {}));
    insert.run('advanced', JSON.stringify(withNormalizedRetrievalSettings(settingsObj.advanced || {})));
    // Going back to the local model costs nothing, so its re-index starts at once.
    const after = readEmbeddingIndexState(db, LOCAL_EMBEDDING).identity;
    if (after.engine === 'local' && !sameIdentity(before, after)) performReindexIfNeeded();
    return { success: true };
  } catch (e) {
    console.error("Error saving settings to SQLite:", e);
    throw e;
  }
});

// --- UI FLAGS ---
// One-time hints stored in settings under a `ui_` prefix.
ipcMain.handle('get-ui-flags', async () => {
  try {
    const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'ui\\_%' ESCAPE '\\'").all();
    const flags = {};
    for (const r of rows) flags[r.key.slice(3)] = r.value === '1';
    return flags;
  } catch (e) {
    console.error("Error reading UI flags from SQLite:", e);
    return {};
  }
});

ipcMain.handle('set-ui-flag', async (event, key) => {
  try {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, '1')").run(`ui_${key}`);
    return { success: true };
  } catch (e) {
    console.error("Error saving UI flag to SQLite:", e);
    throw e;
  }
});

// --- WHAT'S NEW ---
// One What's New per major line. A new minor opens it by itself; a patch waits behind the title bar pill.
const whatsNewLine = version => String(parseInt(version, 10));
const whatsNewMinor = version => String(version).split(/[.-]/).slice(0, 2).join('.');

ipcMain.handle('get-whats-new-state', async () => {
  const { app } = require('electron');
  try {
    const current = app.getVersion();
    const lastSeenRow = db.prepare("SELECT value FROM settings WHERE key = 'lastSeenVersion'").get();
    const globalSeenRow = db.prepare("SELECT value FROM settings WHERE key = 'globalWhatsNewSeenLine'").get();
    const lastSeen = lastSeenRow ? lastSeenRow.value : null;
    const fresh = Boolean(db.isFreshInstall);

    // x.0.0 greets everyone not yet on it, beta players included; skipping straight to a later patch
    // from an older minor still shows the overview, and new installs see it once.
    const firstOfLine = /^\d+\.0\.0(?:-|$)/.test(current);
    const fromOlderMinor = Boolean(lastSeen) && whatsNewMinor(lastSeen) !== whatsNewMinor(current);
    const show = firstOfLine
      ? lastSeen !== current
      : fromOlderMinor || (fresh && globalSeenRow?.value !== whatsNewLine(current));
    // Only someone who already read this minor's overview gets the patch's own notes first.
    const latest = !/^\d+\.\d+\.0(?:-|$)/.test(current) && Boolean(lastSeen) && !fromOlderMinor;
    const pill = !show && latest && lastSeen !== current;
    return { show, pill, latest, type: 'global', version: current };
  } catch (e) {
    console.error("Error reading What's New state from SQLite:", e);
    return { show: false, version: null };
  }
});

ipcMain.handle('mark-whats-new-seen', async (event, { type } = {}) => {
  const { app } = require('electron');
  try {
    const current = app.getVersion();
    const saveSetting = db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");

    if (type === 'global') {
      saveSetting.run('globalWhatsNewSeenLine', whatsNewLine(current));
    }

    saveSetting.run('lastSeenVersion', current);
    return { success: true };
  } catch (e) {
    console.error("Error saving What's New seen version to SQLite:", e);
    throw e;
  }
});

// --- NEW YEAR LETTER ---
const { NEW_YEAR_LETTER, newYearLetterInSeason } = require('../../dist-main/shared/season');

ipcMain.handle('get-new-year-letter', async () => {
  try {
    if (!newYearLetterInSeason()) return { show: false };
    const seen = db.prepare("SELECT value FROM settings WHERE key = 'newYearLetterSeen'").get()?.value;
    if (seen === NEW_YEAR_LETTER) return { show: false };
    // It thanks people who were here last year, so someone who installs in January never gets it.
    if (db.isFreshInstall) {
      markNewYearLetterSeen();
      return { show: false };
    }
    return { show: true };
  } catch (e) {
    console.error('Error reading the New Year letter state from SQLite:', e);
    return { show: false };
  }
});

function markNewYearLetterSeen() {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('newYearLetterSeen', ?)").run(NEW_YEAR_LETTER);
}

ipcMain.handle('mark-new-year-letter-seen', async () => {
  markNewYearLetterSeen();
  return { success: true };
});

// --- UTILITIES IPC HANDLERS ---
ipcMain.on('open-workspace-folder', () => {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  shell.openPath(dataDir);
});

const { listMigrationBackups } = require('./database/migration-backup');
const migrationBackupDir = path.join(dataDir, 'backups');

ipcMain.handle('list-migration-backups', () => listMigrationBackups(migrationBackupDir));

ipcMain.on('open-migration-backups-folder', () => {
  fs.mkdirSync(migrationBackupDir, { recursive: true });
  shell.openPath(migrationBackupDir);
});

// --- WORKFLOW GENERATION IPC HANDLERS ---
const { runWorkflow, cancelGeneration, resolveErrorDeferred, resolveOverflowDeferred } = require('./workflow-runner');

ipcMain.handle('send-message', async (event, { chatId, thread, messageContent, targetId, attachedFiles, historyEdit, regenerateMessageId }) => {
  try {
    return await runWorkflow({ chatId, thread, messageContent, targetId, attachedFiles, historyEdit, regenerateMessageId, webContents: event.sender });
  } catch (error) {
    console.error("Error in send-message IPC handler:", error);
    throw error;
  }
});

ipcMain.on('cancel-generation', () => {
  cancelGeneration();
});

ipcMain.on('respond-to-error', (event, payload) => {
  const decision = typeof payload === 'string' ? payload : payload?.decision;
  resolveErrorDeferred(decision, payload?.runId);
});

ipcMain.on('respond-to-overflow', (event, { decision, editedText, runId } = {}) => {
  resolveOverflowDeferred(decision, editedText, runId);
});

// --- UTILITIES SYSTEM DIALOGS HANDLERS ---
// A backup stays one file: the story files ride inside the copy and come back out on restore.
function packStoryFilesInto(backupPath) {
  const Database = require('better-sqlite3');
  const { packWorldFiles } = require('../../dist-main/main/features/narrative/umwelt/world-files');
  return packWorldFiles(db, backupPath, file => new Database(file));
}

ipcMain.handle('backup-workspace', async (event) => {
  try {
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow.fromWebContents(event.sender);

    const { filePath } = await dialog.showSaveDialog(win, {
      title: 'Export Workspace Backup',
      defaultPath: path.join(os.homedir(), 'Downloads', 'kallamo_backup.db'),
      filters: [
        { name: 'SQLite Database', extensions: ['db'] }
      ]
    });

    if (filePath) {
      await db.backup(filePath);
      packStoryFilesInto(filePath);
      return { success: true, filePath };
    }
    return { cancelled: true };
  } catch (err) {
    console.error("Backup failed:", err);
    throw err;
  }
});

ipcMain.handle('restore-workspace', async (event) => {
  try {
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow.fromWebContents(event.sender);

    const { filePaths } = await dialog.showOpenDialog(win, {
      title: 'Import Workspace Backup',
      ...(fs.existsSync(migrationBackupDir) ? { defaultPath: migrationBackupDir } : {}),
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
      properties: ['openFile']
    });

    if (!filePaths || filePaths.length === 0) {
      return { cancelled: true };
    }

    const pickedFile = filePaths[0];

    const Database = require('better-sqlite3');
    let tempDb;
    try {
      tempDb = new Database(pickedFile, { readonly: true });

      const integrity = tempDb.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') {
        throw new Error("Database integrity check failed.");
      }

      const requiredTables = ['chats', 'messages', 'knowledge_chunks', 'settings'];
      for (const table of requiredTables) {
        const row = tempDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table);
        if (!row) {
          throw new Error(`Required table "${table}" is missing.`);
        }
      }
    } catch (validationErr) {
      console.error("Backup validation failed:", validationErr);
      return { success: false, error: `Invalid backup file: ${validationErr.message}` };
    } finally {
      if (tempDb) {
        try { tempDb.close(); } catch (e) { }
      }
    }

    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Cancel', 'Restore & Restart'],
      defaultId: 0,
      title: 'Restore Workspace',
      message: 'This will replace ALL current data. A safety backup of your current workspace will be saved. Continue?',
      detail: 'The application will restart to complete the restore process safely.'
    });

    if (response !== 1) {
      return { cancelled: true };
    }

    // WAL-safe snapshot of the current DB before overwriting (db.backup, not copyFileSync)
    const timestamp = Date.now();
    const safetyBackupPath = path.join(dataDir, `pre-restore-backup-${timestamp}.db`);
    await db.backup(safetyBackupPath);
    packStoryFilesInto(safetyBackupPath);

    try {
      const files = fs.readdirSync(dataDir);
      const backups = files
        .filter(f => f.startsWith('pre-restore-backup-') && f.endsWith('.db'))
        .map(f => {
          const part = f.substring('pre-restore-backup-'.length, f.length - '.db'.length);
          const ts = parseInt(part, 10);
          return { file: f, ts };
        })
        .filter(b => !isNaN(b.ts))
        .sort((a, b) => b.ts - a.ts); // newest first

      if (backups.length > 5) {
        const filesToDelete = backups.slice(5);
        for (const b of filesToDelete) {
          const bp = path.join(dataDir, b.file);
          if (fs.existsSync(bp)) fs.unlinkSync(bp);
        }
      }
    } catch (e) {
      console.error("Failed to prune old safety backups:", e);
    }

    const stagedPath = path.join(dataDir, 'restore-staged.db');
    fs.copyFileSync(pickedFile, stagedPath);

    const markerPath = path.join(dataDir, 'RESTORE_PENDING.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      staged: 'restore-staged.db',
      ts: timestamp,
      sourceName: path.basename(pickedFile)
    }, null, 2), 'utf8');

    setTimeout(() => {
      app.releaseSingleInstanceLock();
      app.relaunch();
      app.exit(0);
    }, 1000);

    return { success: true };
  } catch (err) {
    console.error("Restore failed:", err);
    return { success: false, error: err.message || 'An unexpected error occurred.' };
  }
});

ipcMain.handle('purge-vectors', async (event) => {
  try {
    db.prepare('DELETE FROM knowledge_chunks').run();
    db.prepare('DELETE FROM knowledge_chunks_fts').run();
    console.log("Vector DB cache purged successfully.");
    return { success: true };
  } catch (err) {
    console.error("Purge vectors failed:", err);
    throw err;
  }
});

ipcMain.handle('clear-model-cache', async (event) => {
  try {
    const cacheDir = path.join(os.homedir(), '.cache', 'huggingface');
    if (fs.existsSync(cacheDir)) {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
    console.log("Embedding models cache cleared.");
    return { success: true };
  } catch (err) {
    console.error("Clear cache failed:", err);
    throw err;
  }
});

ipcMain.handle('save-chat-manual-snippet', async (event, { chatId, snippetId, title, content }) => {
  try {
    const vectorData = await vectorizeChunks([content], title);
    const chunk = vectorData[0] || null;
    if (chunk) {
      const insertChunk = db.prepare(`
        INSERT OR REPLACE INTO knowledge_chunks (id, ownerId, ownerType, source, text, vector, createdAt, content_hash, memoryBlockId)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      db.transaction(() => {
        db.prepare('DELETE FROM entity_enrichment_chunks WHERE chunkId = ?').run(snippetId);
        db.prepare('UPDATE entity_update_evidence SET state = ?, reason = ? WHERE chunk_id = ?').run('invalidated', 'source-deleted', snippetId);
        insertChunk.run(snippetId, chatId, 'chat_memory', title, content, JSON.stringify(chunk.vector), Date.now(), hashText(content), snippetId);
      })();
    }

    return { success: true };
  } catch (e) {
    console.error("Error saving manual chat snippet vector:", e);
    throw e;
  }
});

ipcMain.handle('delete-chat-manual-snippet', async (event, { chatId, snippetId }) => {
  try {
    db.transaction(() => {
      db.prepare('DELETE FROM knowledge_chunks WHERE ownerId = ? AND id = ?').run(chatId, snippetId);
    })();

    return { success: true };
  } catch (e) {
    console.error("Error deleting manual snippet:", e);
    throw e;
  }
});

ipcMain.handle('get-chat-kb-blocks', async (event, { chatId }) => {
  try {
    const loadedKbData = [];
    const chunkTags = getChatKbTags(chatId);

    const ragChunks = db.prepare('SELECT id, source, text, enabled, manuallyEdited FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?').all(chatId, 'chat_kb');
    ragChunks.forEach((v) => {
      let cleanText = v.text || '';
      if (cleanText.startsWith('Document:') && cleanText.includes('\nContent: ')) {
        cleanText = cleanText.substring(cleanText.indexOf('\nContent: ') + 10);
      }
      loadedKbData.push({
        id: v.id,
        type: 'rag',
        source: v.source,
        text: cleanText,
        enabled: v.enabled !== 0,
        manuallyEdited: v.manuallyEdited === 1,
        tags: chunkTags[v.id] || { keywords: [], entities: [] },
        rawItem: v
      });
    });

    const chatRow = db.prepare('SELECT memoryBlocks, knowledgeFiles FROM chats WHERE id = ?').get(chatId);
    if (chatRow && chatRow.memoryBlocks) {
      try {
        const snippets = JSON.parse(chatRow.memoryBlocks);

        for (const v of snippets) {
          if (!v.id) continue;
          if (v.type === 'summarized') continue; // Skip migration check for history summaries

          if (v.strategy === 'constant') {
            db.transaction(() => {
              db.prepare('DELETE FROM knowledge_chunks WHERE ownerId = ? AND id = ?').run(chatId, v.id);
            })();
            continue;
          }

          const exists = db.prepare('SELECT id FROM knowledge_chunks WHERE ownerId = ? AND id = ?').get(chatId, v.id);
          if (!exists) {
            console.log(`[Migration] Manual snippet ${v.id} ("${v.title || v.source}") missing from SQLite. Vectorizing...`);
            const content = v.summary || v.text || '';
            const title = v.title || v.source || 'Custom Memory';
            try {
              const vectorData = await vectorizeChunks([content], title);
              const chunk = vectorData[0] || null;
              if (chunk) {
                const insertChunk = db.prepare(`
                  INSERT OR REPLACE INTO knowledge_chunks (id, ownerId, ownerType, source, text, vector, createdAt, content_hash, memoryBlockId)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                `);
                db.transaction(() => {
                  insertChunk.run(v.id, chatId, 'chat_memory', title, content, JSON.stringify(chunk.vector), Date.now(), hashText(content), v.id);
                })();
              }
            } catch (err) {
              console.error(`Failed to migrate manual snippet ${v.id}:`, err);
            }
          }
        }

        snippets.forEach((v, idx) => {
          if (v.type === 'summarized') return; // Skip history summaries so they are not loaded as manual/custom snippets

          let cleanText = v.summary || v.text || '';
          if (cleanText.startsWith('Document:') && cleanText.includes('\nContent: ')) {
            cleanText = cleanText.substring(cleanText.indexOf('\nContent: ') + 10);
          }
          const rawItem = v.rawItem || {
            id: v.id,
            source: v.title || v.source || 'Custom Memory',
            text: v.summary || v.text || '',
            keywords: v.keywords || [],
            profiles: v.profiles || []
          };
          loadedKbData.push({
            id: v.id || `manual_${Date.now()}_${idx}`,
            type: 'manual',
            source: v.title || v.source || 'Custom Memory',
            text: cleanText,
            strategy: v.strategy || 'rag_search',
            enabled: v.enabled !== false,
            profiles: v.profiles || [],
            rawItem: {
              ...rawItem,
              strategy: v.strategy || 'rag_search',
              profiles: rawItem.profiles || v.profiles || []
            }
          });
        });
      } catch (e) {
        console.error("Error reading chat memoryBlocks:", e);
      }
    }

    if (chatRow && chatRow.knowledgeFiles) {
      try {
        const files = JSON.parse(chatRow.knowledgeFiles);
        for (let idx = 0; idx < files.length; idx++) {
          const file = files[idx];
          const isConstant = !file.strategy || file.strategy === 'constant' || file.strategy === 'full_context';
          if (isConstant) {
            const dbRows = db.prepare('SELECT id FROM knowledge_chunks WHERE ownerId = ? AND source = ?').all(chatId, file.name);
            if (dbRows.length > 0) {
              db.transaction(() => {
                const deleteChunk = db.prepare('DELETE FROM knowledge_chunks WHERE id = ?');
                for (const r of dbRows) {
                  deleteChunk.run(r.id);
                }
              })();
            }

            let content = '';
            if (file.internalPath && fs.existsSync(file.internalPath)) {
              try {
                const ext = path.extname(file.name).toLowerCase();
                if (ext === '.txt' || ext === '.md' || ext === '.json' || ext === '.csv') {
                  content = fs.readFileSync(file.internalPath, 'utf8');
                } else {
                  content = await extractTextFromFile(file.internalPath);
                }
              } catch (e) {
                console.error("Error reading chat constant file:", e);
              }
            }
            loadedKbData.push({
              id: `const_${Date.now()}_${idx}`,
              type: 'constant',
              source: file.name,
              text: content || '',
              enabled: file.enabled !== false,
              rawItem: file
            });
          }
        }
      } catch (e) {
        console.error("Error parsing chat knowledgeFiles:", e);
      }
    }

    for (const b of loadedKbData) {
      if (b.tokenCount == null) {
        b.tokenCount = countTokens(b.text || '');
      }
    }

    return loadedKbData;
  } catch (e) {
    console.error("Error getting chat KB blocks:", e);
    throw e;
  }
});

ipcMain.handle('save-chat-kb-block', async (event, { chatId, block }) => {
  try {
    if (block.type === 'manual') {
      const snippetId = block.id && !block.id.startsWith('manual_new') ? block.id : `manual_${Date.now()}`;

      const cleanKeywords = Array.isArray(block.keywords)
        ? block.keywords.map(k => {
          const trimmed = k.trim().toLowerCase();
          return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
        }).filter(Boolean)
        : [];

      // Resolve the enable flag up front so a rebuilt searchable chunk keeps it
      // (the INSERT below would otherwise reset enabled to the default).
      const existingMemoryRow = db.prepare('SELECT memoryBlocks FROM chats WHERE id = ?').get(chatId);
      const existingEntry = existingMemoryRow && existingMemoryRow.memoryBlocks
        ? JSON.parse(existingMemoryRow.memoryBlocks).find(b => b.id === snippetId)
        : null;
      const resolvedEnabled = block.enabled !== undefined
        ? block.enabled !== false
        : (existingEntry ? existingEntry.enabled !== false : true);

      if (block.strategy === 'constant') {
        db.transaction(() => {
          db.prepare('DELETE FROM knowledge_chunks WHERE ownerId = ? AND id = ?').run(chatId, snippetId);
        })();
      } else {
        const vectorData = await vectorizeChunks([block.text], block.source || 'Custom Memory', null, cleanKeywords);
        const chunk = vectorData[0] || null;
        if (chunk) {
          chunk.id = snippetId;
          chunk.blockId = snippetId;
          chunk.keywords = cleanKeywords;

          const insertChunk = db.prepare(`
            INSERT OR REPLACE INTO knowledge_chunks (id, ownerId, ownerType, source, text, vector, createdAt, enabled, content_hash, memoryBlockId)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          db.transaction(() => {
            db.prepare('DELETE FROM entity_enrichment_chunks WHERE chunkId = ?').run(snippetId);
            db.prepare('UPDATE entity_update_evidence SET state = ?, reason = ? WHERE chunk_id = ?').run('invalidated', 'source-deleted', snippetId);
            insertChunk.run(
              snippetId,
              chatId,
              'chat_memory',
              block.source || 'Custom Memory',
              chunk.text,
              JSON.stringify(chunk.vector),
              Date.now(),
              resolvedEnabled ? 1 : 0,
              hashText(chunk.text),
              snippetId
            );
          })();
          try {
            require('./features/world-index/name-tags').applyNameTags(db, chatId, [{ id: snippetId, text: chunk.text }]);
          } catch (e) {
            console.error('[Custom Memory] name tags failed (save continues):', e.message);
          }

          // Apply explicit entity-tag edits from the editor. World Index tagging itself
          // is intentionally user-triggered through the Memory view.
          try {
            const removed = Array.isArray(block.entityTagsRemoved) ? block.entityTagsRemoved : [];
            const added = Array.isArray(block.entityTagsAdded) ? block.entityTagsAdded : [];
            const del = db.prepare('DELETE FROM chunk_tags WHERE chunkId = ? AND entity = ?');
            for (const eid of removed) del.run(snippetId, eid);
            const ins = db.prepare('INSERT OR IGNORE INTO chunk_tags (chunkId, tag, entity) VALUES (?, ?, ?)');
            for (const eid of added) {
              const ent = entitiesStore.getEntity(eid);
              if (ent) ins.run(snippetId, ent.canonicalName, eid);
            }
          } catch (e) {
            console.error('[Custom Memory] entity tag edits failed (save continues):', e.message);
          }
        }
      }

      const chatRow = db.prepare('SELECT memoryBlocks FROM chats WHERE id = ?').get(chatId);
      let memoryBlocks = [];
      if (chatRow && chatRow.memoryBlocks) {
        memoryBlocks = JSON.parse(chatRow.memoryBlocks);
      }

      const snippetCard = {
        id: snippetId,
        title: block.source || 'Custom Memory',
        summary: block.text,
        type: 'manual',
        strategy: block.strategy || 'rag_search',
        profiles: block.profiles || [],
        keywords: cleanKeywords,
        enabled: resolvedEnabled
      };

      const index = memoryBlocks.findIndex(b => b.id === snippetId);
      if (index >= 0) {
        memoryBlocks[index] = snippetCard;
      } else {
        memoryBlocks.unshift(snippetCard);
      }

      db.prepare('UPDATE chats SET memoryBlocks = ? WHERE id = ?').run(JSON.stringify(memoryBlocks), chatId);
    }
    else if (block.type === 'constant') {
      const chatRow = db.prepare('SELECT knowledgeFiles FROM chats WHERE id = ?').get(chatId);
      if (chatRow && chatRow.knowledgeFiles) {
        const files = JSON.parse(chatRow.knowledgeFiles);
        const fileIndex = files.findIndex(f => f.name === block.source);
        if (fileIndex >= 0) {
          const file = files[fileIndex];
          if (file.internalPath) {
            fs.writeFileSync(file.internalPath, block.text, 'utf8');
            const stats = fs.statSync(file.internalPath);
            file.size = stats.size;
            files[fileIndex] = file;
            db.prepare('UPDATE chats SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(files), chatId);
          }
        }
      }
    }
    else if (block.type === 'rag') {
      const vectorData = await vectorizeChunks([block.text], block.source);
      const chunk = vectorData[0] || null;
      if (chunk) {
        db.transaction(() => {
          db.prepare('DELETE FROM entity_enrichment_chunks WHERE chunkId = ?').run(block.id);
          db.prepare('UPDATE entity_update_evidence SET state = ?, reason = ? WHERE chunk_id = ?').run('invalidated', 'source-deleted', block.id);
          db.prepare('UPDATE knowledge_chunks SET text = ?, vector = ?, content_hash = ?, manuallyEdited = 1 WHERE id = ?').run(
            chunk.text,
            JSON.stringify(chunk.vector),
            hashText(chunk.text),
            block.id
          );
        })();
      }
    }

    return { success: true };
  } catch (e) {
    console.error("Error saving chat KB block:", e);
    throw e;
  }
});

// Title-only: no re-embed or re-tag needed.
ipcMain.handle('rename-chat-kb-block', async (event, { chatId, blockId, title }) => {
  try {
    const newTitle = (title || '').trim();
    if (!newTitle) return { success: false };

    db.prepare('UPDATE knowledge_chunks SET source = ? WHERE ownerId = ? AND id = ?').run(newTitle, chatId, blockId);

    const chatRow = db.prepare('SELECT memoryBlocks FROM chats WHERE id = ?').get(chatId);
    if (chatRow && chatRow.memoryBlocks) {
      const memoryBlocks = JSON.parse(chatRow.memoryBlocks);
      const index = memoryBlocks.findIndex(b => b.id === blockId);
      if (index >= 0) {
        memoryBlocks[index] = { ...memoryBlocks[index], title: newTitle };
        db.prepare('UPDATE chats SET memoryBlocks = ? WHERE id = ?').run(JSON.stringify(memoryBlocks), chatId);
      }
    }

    return { success: true };
  } catch (e) {
    console.error("Error renaming chat KB block:", e);
    throw e;
  }
});

ipcMain.handle('set-chat-kb-block-profiles', async (event, { chatId, blockId, profiles }) => {
  try {
    const chatRow = db.prepare('SELECT memoryBlocks FROM chats WHERE id = ?').get(chatId);
    if (!chatRow?.memoryBlocks) return { success: false, error: 'Memory block not found.' };

    const memoryBlocks = JSON.parse(chatRow.memoryBlocks);
    const index = memoryBlocks.findIndex(block => block.id === blockId);
    if (index < 0) return { success: false, error: 'Memory block not found.' };

    memoryBlocks[index] = { ...memoryBlocks[index], profiles: Array.isArray(profiles) ? profiles : [] };
    db.prepare('UPDATE chats SET memoryBlocks = ? WHERE id = ?').run(JSON.stringify(memoryBlocks), chatId);
    return { success: true };
  } catch (e) {
    console.error('Error setting chat KB block profiles:', e);
    throw e;
  }
});

ipcMain.handle('delete-chat-kb-block', async (event, { chatId, block }) => {
  try {
    if (block.type === 'summarized') {
      // Dropped messages return only through a full rebuild.
      deleteSummaryBlock(db, chatId, block.id);
    }
    else if (block.type === 'manual') {
      const chatRow = db.prepare('SELECT memoryBlocks FROM chats WHERE id = ?').get(chatId);
      if (chatRow && chatRow.memoryBlocks) {
        let memoryBlocks = JSON.parse(chatRow.memoryBlocks);
        memoryBlocks = memoryBlocks.filter(b => b.id !== block.id);
        db.prepare('UPDATE chats SET memoryBlocks = ? WHERE id = ?').run(JSON.stringify(memoryBlocks), chatId);
      }

      db.transaction(() => {
        db.prepare('DELETE FROM knowledge_chunks WHERE ownerId = ? AND id = ?').run(chatId, block.id);
      })();
    }
    else if (block.type === 'constant') {
      const chatRow = db.prepare('SELECT knowledgeFiles FROM chats WHERE id = ?').get(chatId);
      if (chatRow && chatRow.knowledgeFiles) {
        let files = JSON.parse(chatRow.knowledgeFiles);
        const fileObj = files.find(f => f.name === block.source);
        files = files.filter(f => f.name !== block.source);
        db.prepare('UPDATE chats SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(files), chatId);

        if (fileObj && fileObj.internalPath) {
          if (fs.existsSync(fileObj.internalPath)) {
            try { fs.unlinkSync(fileObj.internalPath); } catch (e) { }
          }
          const filesPath = path.join(chatsDir, chatId, 'Files', fileObj.name);
          if (fs.existsSync(filesPath)) {
            try { fs.unlinkSync(filesPath); } catch (e) { }
          }
        }
      }
    }
    else if (block.type === 'rag') {
      db.prepare('DELETE FROM knowledge_chunks WHERE id = ?').run(block.id);

      const remainingRow = db.prepare('SELECT COUNT(*) as cnt FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ? AND source = ?').get(chatId, 'chat_kb', block.source);
      const remainingCount = remainingRow ? remainingRow.cnt : 0;

      if (remainingCount === 0) {
        const chatRow = db.prepare('SELECT knowledgeFiles FROM chats WHERE id = ?').get(chatId);
        if (chatRow && chatRow.knowledgeFiles) {
          let files = JSON.parse(chatRow.knowledgeFiles);
          const fileObj = files.find(f => f.name === block.source);
          files = files.filter(f => f.name !== block.source);
          db.prepare('UPDATE chats SET knowledgeFiles = ? WHERE id = ?').run(JSON.stringify(files), chatId);

          if (fileObj && fileObj.internalPath) {
            if (fs.existsSync(fileObj.internalPath)) {
              try { fs.unlinkSync(fileObj.internalPath); } catch (e) { }
            }
            const filesPath = path.join(chatsDir, chatId, 'Files', fileObj.name);
            if (fs.existsSync(filesPath)) {
              try { fs.unlinkSync(filesPath); } catch (e) { }
            }
          }
        }
      }
    }

    return { success: true };
  } catch (e) {
    console.error("Error deleting chat KB block:", e);
    throw e;
  }
});

ipcMain.handle('test-chat-rag-search', async (event, { chatId, queryText, profileId }) => {
  try {
    const profile = profileId ? db.prepare('SELECT * FROM writing_profiles WHERE id = ?').get(profileId) : null;

    let searchQuery = queryText;
    let isAgenticApplied = false;

    if (profile && profile.isAgentic === 1) {
      const { sendApiRequest } = require('./features/llm/llm.service');
      try {
        const agenticSystemPrompt = profile.agenticPrompt && profile.agenticPrompt.trim()
          ? profile.agenticPrompt.trim()
          : "You are a search query optimizer. Extract the specific names, proper nouns, and primary search keywords from the user prompt. Always keep specific names and proper nouns intact. Output ONLY the optimized query terms without quotes, introduction, or explanation.";

        const refinedOutput = await sendApiRequest({
          apiProfileId: profile.apiProfileId,
          model: profile.model,
          systemPrompt: agenticSystemPrompt,
          chatHistory: [],
          newPrompt: queryText,
          temperature: 0.1,
          maxTokens: 100,
          maxPayloadTokens: db.prepare('SELECT maxContext FROM chats WHERE id = ?').get(chatId)?.maxContext,
          manualMode: false,
          manualJson: '',
          sessionKey: chatId
        });

        if (refinedOutput && refinedOutput.trim() && !refinedOutput.startsWith('[Error]') && !refinedOutput.startsWith('[Connection Error]')) {
          searchQuery = refinedOutput.trim().replace(/^["']|["']$/g, '').replace(/\.$/, '').trim();
          isAgenticApplied = true;
          console.log(`[Simulator Agentic RAG] Refined query: "${searchQuery}"`);
        }
      } catch (err) {
        console.error("Agentic RAG refinement in simulator failed:", err);
      }
    }

    const chatKbResults = await searchChatKnowledgeBase(searchQuery, chatId);
    const memoryResults = await searchChatMemories(searchQuery, chatId);

    let profileKbResults = [];
    if (profile) {
      const results = await searchKnowledgeBase(searchQuery, profileId);
      if (results && results.length > 0) {
        profileKbResults = results.map(r => ({ source: r.source, text: r.text, score: r.score }));
      }
    }

    return {
      searchQuery,
      isAgenticApplied,
      kbResults: chatKbResults.map(r => ({ source: r.source, text: r.text, score: r.score })),
      memoryResults: memoryResults.map(r => ({ source: r.title || 'Summarized History', text: r.text, score: r.score })),
      profileResults: profileKbResults
    };
  } catch (e) {
    console.error("Error testing chat RAG search:", e);
    return { kbResults: [], memoryResults: [], profileResults: [], searchQuery: queryText, isAgenticApplied: false };
  }
});

// --- VARIABLES IPC HANDLERS ---
ipcMain.handle('variables:get', async () => {
  try {
    return db.prepare('SELECT * FROM variables ORDER BY name ASC').all();
  } catch (e) {
    console.error("Error fetching variables:", e);
    throw e;
  }
});

ipcMain.handle('variables:save', async (event, variable) => {
  try {
    const stmt = db.prepare(`
      INSERT INTO variables (id, name, key, value, description)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        key = excluded.key,
        value = excluded.value,
        description = excluded.description,
        last_modified = (strftime('%s', 'now') * 1000)
    `);
    stmt.run(
      variable.id,
      variable.name,
      variable.key,
      variable.value,
      variable.description || ''
    );
    return { success: true };
  } catch (e) {
    console.error("Error saving variable:", e);
    throw e;
  }
});

ipcMain.handle('variables:delete', async (event, id) => {
  try {
    db.prepare('DELETE FROM variables WHERE id = ?').run(id);
    return { success: true };
  } catch (e) {
    console.error("Error deleting variable:", e);
    throw e;
  }
});

// --- RAG RE-INDEXING ---
// Re-vectorizes everything when the index was made by another embedding engine, connection or model.
// The local model runs on its own; a connection is paid per passage, so it only runs when asked.
const { app } = require('electron');
const { readEmbeddingIndexState, writeIndexStamp, sameIdentity } = require('./features/knowledge/embedding-index');
const LOCAL_EMBEDDING = { model: RAG_MODEL_ID, dimension: RAG_MODEL_DIM };
let reindexRun = null;

function performReindexIfNeeded(options = {}) {
  if (!reindexRun) reindexRun = runReindex(options).finally(() => { reindexRun = null; });
  return reindexRun;
}

async function runReindex({ allowConnection = false } = {}) {
  try {
    const { isLocalEngineInstalled } = require('./rag-service');
    const { state, identity } = readEmbeddingIndexState(db, LOCAL_EMBEDDING);
    if (state !== 'stale') return { success: true, reindexed: false };

    if (identity.engine === 'external') {
      if (!allowConnection) {
        console.log('[Re-Index] The index was made by another embedding model; waiting for Re-index in Settings.');
        return { success: false, reindexed: false };
      }
      if (!identity.apiProfileId || !identity.model) {
        return { success: false, reindexed: false, message: 'Choose the connection and model for embeddings first.' };
      }
    } else if (!isLocalEngineInstalled()) {
      console.log('[Re-Index] Local embedding engine is not installed. Skipping background re-indexing.');
      const windows = BrowserWindow.getAllWindows();
      if (windows.length > 0 && !windows[0].webContents.isDestroyed()) {
        windows[0].webContents.send('reindex-progress', {
          status: 'idle',
          message: 'Download the Local AI Engine to finish indexing.'
        });
      }
      return { success: false, reindexed: false };
    }

    console.log(`[Re-Index] Index made by another embedding model. Re-indexing with ${identity.engine === 'local' ? 'the local model' : identity.model}...`);

    const windows = BrowserWindow.getAllWindows();
    const sender = windows.length > 0 ? windows[0].webContents : null;
    const sendProgress = (data) => {
      if (sender && !sender.isDestroyed()) {
        sender.send('reindex-progress', data);
      }
    };

    sendProgress({ status: 'started', message: 'Re-indexing documents and memories...' });

    // Pre-flight: one embedding must work before any stored vector is touched.
    try {
      await generateEmbeddingVector('Kallamo', false);
    } catch (preflightErr) {
      console.error('[Re-Index] Embedding failed before re-indexing. Aborting WITHOUT stamping:', preflightErr);
      const reason = String(preflightErr?.message || preflightErr).replace(/^\[[A-Z_]+\]\s*/, '');
      sendProgress({ status: 'error', message: `Re-indexing stopped before it began: ${reason}` });
      return { success: false, reindexed: false, message: reason };
    }

    let successCount = 0;
    let failureCount = 0;

    const memoryChunks = db.prepare("SELECT * FROM knowledge_chunks WHERE ownerType = 'chat_memory'").all();
    let processed = 0;
    const totalMemories = memoryChunks.length;

    for (const chunk of memoryChunks) {
      try {
        const newVector = await generateEmbeddingVector(chunk.text, false);
        db.prepare('UPDATE knowledge_chunks SET vector = ? WHERE id = ?').run(
          JSON.stringify(newVector), chunk.id
        );
        successCount++;
      } catch (e) {
        failureCount++;
        console.error(`[Re-Index] Failed to re-vectorize memory chunk ${chunk.id}:`, e);
      }
      processed++;
      sendProgress({
        status: 'running',
        phase: 'memories',
        current: processed,
        total: totalMemories,
        message: `Re-indexing memories (${processed}/${totalMemories})...`
      });
    }

    let chunkSize = 500;
    try {
      const rowAdvanced = db.prepare("SELECT value FROM settings WHERE key = 'advanced'").get();
      if (rowAdvanced) {
        const advanced = JSON.parse(rowAdvanced.value);
        chunkSize = parseInt(advanced.chunkSize, 10) || 500;
      }
    } catch (e) { }

    const fileOwners = db.prepare(
      "SELECT DISTINCT ownerId, ownerType FROM knowledge_chunks WHERE ownerType IN ('profile_kb', 'chat_kb')"
    ).all();

    let fileTotal = 0;
    for (const owner of fileOwners) {
      const sourcesCount = db.prepare(
        'SELECT COUNT(DISTINCT source) AS c FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?'
      ).get(owner.ownerId, owner.ownerType);
      fileTotal += (sourcesCount ? sourcesCount.c : 0);
    }
    let fileProcessed = 0;

    for (const owner of fileOwners) {
      const sources = db.prepare(
        'SELECT DISTINCT source FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ?'
      ).all(owner.ownerId, owner.ownerType);

      for (const srcRow of sources) {
        const sourceName = srcRow.source;
        sendProgress({
          status: 'running',
          phase: 'files',
          current: fileProcessed + 1,
          total: fileTotal,
          message: `Re-indexing: ${sourceName}...`
        });

        let baseDir;
        if (owner.ownerType === 'profile_kb') {
          baseDir = path.join(profilesDir, owner.ownerId, 'KnowledgeBase');
        } else {
          baseDir = path.join(chatsDir, owner.ownerId, 'KnowledgeBase');
        }

        const filePath = path.join(baseDir, sourceName);
        let success = false;

        // Edited files are never re-chunked from disk; the stored text is re-embedded instead.
        const editedCount = db.prepare(
          'SELECT COUNT(*) AS c FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ? AND source = ? AND manuallyEdited = 1'
        ).get(owner.ownerId, owner.ownerType, sourceName);
        const hasManualEdits = editedCount && editedCount.c > 0;

        if (!hasManualEdits && fs.existsSync(filePath)) {
          try {
            const text = await extractTextFromFile(filePath);
            if (text && text.trim().length > 0) {
              const chunks = chunkText(text, chunkSize);
              const vectors = await vectorizeChunks(chunks, sourceName, null);

              deleteChunksFromDb(owner.ownerId, owner.ownerType, sourceName);
              insertChunksToDb(owner.ownerId, owner.ownerType, vectors);
              successCount += vectors.length;
              success = true;
            }
          } catch (e) {
            console.error(`[Re-Index] Failed to re-index file ${sourceName} from disk, falling back to database chunks:`, e);
          }
        }

        if (!success) {
          console.log(`[Re-Index] Re-vectorizing database chunks directly for ${sourceName} (${hasManualEdits ? 'has manual edits' : 'no source file'} — re-embedding stored chunks).`);
          const existingChunks = db.prepare('SELECT id, text FROM knowledge_chunks WHERE ownerId = ? AND ownerType = ? AND source = ?').all(owner.ownerId, owner.ownerType, sourceName);
          for (const chunk of existingChunks) {
            try {
              const newVector = await generateEmbeddingVector(chunk.text, false);
              db.prepare('UPDATE knowledge_chunks SET vector = ? WHERE id = ?').run(
                JSON.stringify(newVector), chunk.id
              );
              successCount++;
            } catch (err) {
              failureCount++;
              console.error(`[Re-Index] Failed to re-vectorize database chunk ${chunk.id}:`, err);
            }
          }
        }
        fileProcessed++;
      }
    }

    // Documents, imports and every other kind of passage keep their text and get a new vector.
    const otherChunks = db.prepare(
      "SELECT id, text FROM knowledge_chunks WHERE ownerType NOT IN ('chat_memory', 'profile_kb', 'chat_kb') AND id NOT LIKE 'manual_%'"
    ).all();
    let otherProcessed = 0;
    for (const chunk of otherChunks) {
      try {
        const newVector = await generateEmbeddingVector(chunk.text, false);
        db.prepare('UPDATE knowledge_chunks SET vector = ? WHERE id = ?').run(JSON.stringify(newVector), chunk.id);
        successCount++;
      } catch (e) {
        failureCount++;
        console.error(`[Re-Index] Failed to re-vectorize chunk ${chunk.id}:`, e);
      }
      otherProcessed++;
      sendProgress({
        status: 'running',
        phase: 'documents',
        current: otherProcessed,
        total: otherChunks.length,
        message: `Re-indexing documents (${otherProcessed}/${otherChunks.length})...`
      });
    }

    const manualChunks = db.prepare(
      "SELECT * FROM knowledge_chunks WHERE id LIKE 'manual_%'"
    ).all();

    let manualProcessed = 0;
    const totalManual = manualChunks.length;

    for (const chunk of manualChunks) {
      try {
        const newVector = await generateEmbeddingVector(chunk.text, false);
        db.prepare('UPDATE knowledge_chunks SET vector = ? WHERE id = ?').run(
          JSON.stringify(newVector), chunk.id
        );
        successCount++;
      } catch (e) {
        failureCount++;
        console.error(`[Re-Index] Failed to re-vectorize manual chunk ${chunk.id}:`, e);
      }
      manualProcessed++;
      sendProgress({
        status: 'running',
        phase: 'manual',
        current: manualProcessed,
        total: totalManual,
        message: `Re-indexing manual snippets (${manualProcessed}/${totalManual})...`
      });
    }

    // Settings changed during the run: these vectors belong to neither model, so the stamp stays old.
    const finished = readEmbeddingIndexState(db, LOCAL_EMBEDDING).identity;
    if (failureCount === 0 && sameIdentity(finished, identity)) {
      writeIndexStamp(db, identity);
      sendProgress({ status: 'completed', message: 'Documents and memories are indexed again.' });
      console.log(`[Re-Index] Completed successfully. ${successCount} chunks re-indexed.`);
      return { success: true, reindexed: true };
    }
    // Do NOT stamp: the old stamp keeps the index marked out of date.
    const retry = identity.engine === 'local' ? 'Will retry on next launch.' : 'Run Re-index again in Settings > Embeddings.';
    sendProgress({
      status: 'error',
      message: failureCount
        ? `Re-indexing incomplete: ${failureCount} passage(s) failed. ${retry}`
        : `The embedding settings changed while re-indexing. ${retry}`
    });
    console.error(`[Re-Index] ${failureCount} failures, ${successCount} successes. Stamp NOT written; will retry.`);
    return { success: false, reindexed: false };

  } catch (error) {
    console.error('[Re-Index] Fatal error during re-indexing:', error);
    const windows = BrowserWindow.getAllWindows();
    if (windows.length > 0 && !windows[0].webContents.isDestroyed()) {
      windows[0].webContents.send('reindex-progress', {
        status: 'error',
        message: `Re-indexing failed: ${error.message}`
      });
    }
    return { success: false, reindexed: false, message: error.message };
  }
}

ipcMain.handle('get-embedding-index-status', async (event, pending = null) => {
  try {
    const { state, chunkCount } = readEmbeddingIndexState(db, LOCAL_EMBEDDING, pending);
    return { state, chunkCount, running: Boolean(reindexRun) };
  } catch (e) {
    console.error('Error reading the embedding index status:', e);
    return { state: 'current', chunkCount: 0, running: false };
  }
});

// Settings may still be saving the model name; a paid run must use the model the user sees.
ipcMain.handle('reindex-embeddings', async (event, expected) => {
  const saved = readEmbeddingIndexState(db, LOCAL_EMBEDDING).identity;
  if (expected && !sameIdentity(saved, readEmbeddingIndexState(db, LOCAL_EMBEDDING, expected).identity)) {
    return { success: false, message: 'Settings are still saving. Try again in a moment.' };
  }
  return performReindexIfNeeded({ allowConnection: true });
});

async function autoDownloadEngineIfNeeded() {
  try {
    const { isLocalEngineInstalled } = require('./rag-service');

    let embeddingEngine = 'local';
    try {
      const rowAdvanced = db.prepare("SELECT value FROM settings WHERE key = 'advanced'").get();
      if (rowAdvanced) {
        const advanced = JSON.parse(rowAdvanced.value);
        embeddingEngine = advanced.embeddingEngine || 'local';
      }
    } catch (e) { }

    if (embeddingEngine !== 'local') {
      console.log('[Auto-Download] Embedding engine is not local. Skipping auto-download.');
      performReindexIfNeeded();
      return;
    }

    const platformKey = `${process.platform}-${process.arch}`;
    const asset = ENGINE_ASSETS[platformKey];
    if (!asset) {
      console.log(`[Auto-Download] Unsupported platform: ${platformKey}.`);
      
      // Fallback only if a valid external profile already exists
      try {
        const apiProfiles = db.prepare('SELECT id FROM api_profiles').all();
        const rowAdvanced = db.prepare("SELECT value FROM settings WHERE key = 'advanced'").get();
        const advanced = rowAdvanced ? JSON.parse(rowAdvanced.value) : {};
        
        let hasValidExternalProfile = false;
        if (apiProfiles.length > 0 && advanced.embeddingApiProfileId) {
          hasValidExternalProfile = apiProfiles.some(p => p.id === advanced.embeddingApiProfileId);
        }

        if (hasValidExternalProfile) {
          console.log('[Auto-Download] Valid external profile configured. Switching to external embedding engine...');
          advanced.embeddingEngine = 'external';
          db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('advanced', JSON.stringify(advanced));
          
          const windows = BrowserWindow.getAllWindows();
          if (windows.length > 0 && !windows[0].webContents.isDestroyed()) {
            windows[0].webContents.send('settings-changed');
          }
        }
      } catch (e) {
        console.error('[Auto-Download] Failed to fall back to external engine settings:', e);
      }
      return;
    }

    if (isLocalEngineInstalled()) {
      console.log('[Auto-Download] Local AI Engine is already installed.');
      performReindexIfNeeded();
      return;
    }

    console.log('[Auto-Download] Local AI Engine is absent. Starting background auto-download...');
    const windows = BrowserWindow.getAllWindows();
    const sender = windows.length > 0 ? windows[0].webContents : null;

    if (!sender) {
      console.log('[Auto-Download] No window sender found. Aborting background download.');
      return;
    }

    executeEngineDownload(sender, true).catch(err => {
      console.error('[Auto-Download] Background engine download failed:', err);
    });

  } catch (error) {
    console.error('[Auto-Download] Error checking auto-download on startup:', error);
  }
}

app.whenReady().then(() => {
  // A workspace the app closed on while it was being built is removed whole.
  try {
    const removed = purgeUnfinishedWorkspaces(db, {
      purgeWorkspace: id => purgeWorkspace(db, id),
      removeFolder: id => fs.rmSync(path.join(chatsDir, id), { recursive: true, force: true }),
    });
    if (removed.length) {
      entityImages.sweep();
      console.log(`[Workspaces] Removed ${removed.length} unfinished workspace(s).`);
    }
  } catch (error) {
    console.error('[Workspaces] Could not remove unfinished workspaces:', error);
  }
  // A reply regeneration interrupted by a closed app is undone, so its turn keeps the state it had.
  try {
    const restored = getNarrativeEntitySystem().cancelOpenTurnReplacements();
    if (restored) console.log(`[Narrative State] Restored ${restored} interrupted reply replacement(s).`);
  } catch (error) {
    console.error('[Narrative State] Could not restore interrupted reply replacements:', error);
  }
  // Dead turns whose rows are still there, including any analyzed after they died.
  try {
    const purged = purgeDeadTurns(db);
    if (purged.turns) console.log(`[Narrative State] Removed what ${purged.turns} dead turn(s) left behind.`);
  } catch (error) {
    console.error('[Narrative State] Could not clean up dead turns:', error);
  }

  // One-time orphan + FTS cleanup (v1)
  try {
    const done = db.prepare("SELECT value FROM settings WHERE key = 'orphan_cleanup_v1'").get();
    if (!done) {
      // Empty owner tables with existing chunks means a half-loaded DB: abort rather than mass-delete.
      const profCount = db.prepare('SELECT COUNT(*) c FROM writing_profiles').get().c;
      const chatCount = db.prepare('SELECT COUNT(*) c FROM chats').get().c;
      const chunkCount = db.prepare('SELECT COUNT(*) c FROM knowledge_chunks').get().c;

      if (chunkCount === 0 || profCount > 0 || chatCount > 0) {
        // profile_kb chunks whose owner no longer exists in writing_profiles
        const profOrphans = db.prepare(
          "DELETE FROM knowledge_chunks WHERE ownerType = 'profile_kb' AND ownerId NOT IN (SELECT id FROM writing_profiles)"
        ).run().changes;

        // chat_kb / chat_memory chunks whose owner no longer exists in chats
        const chatOrphans = db.prepare(
          "DELETE FROM knowledge_chunks WHERE ownerType IN ('chat_kb','chat_memory') AND ownerId NOT IN (SELECT id FROM chats)"
        ).run().changes;

        // Rebuild FTS from scratch so it exactly mirrors knowledge_chunks (removes dupes + orphans)
        db.prepare('DELETE FROM knowledge_chunks_fts').run();
        db.prepare('INSERT INTO knowledge_chunks_fts (rowid, chunkId, text) SELECT rowid, id, text FROM knowledge_chunks').run();

        db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('orphan_cleanup_v1', ?)")
          .run(JSON.stringify({ profOrphans, chatOrphans, ts: Date.now() }));
        console.log(`[Cleanup] Removed ${profOrphans} profile + ${chatOrphans} chat orphan chunks; FTS rebuilt.`);
      } else {
        console.warn('[Cleanup] Skipped: owner tables look empty while chunks exist (degenerate state).');
      }
    }
  } catch (e) {
    console.error('[Cleanup] Orphan cleanup failed (non-fatal):', e);
  }

  // Small delay to ensure the renderer has loaded and IPC listeners are registered
  setTimeout(() => {
    autoDownloadEngineIfNeeded();
  }, 3000);
});

// After every handler above exists: the seed imports through them.
try {
  if (getEvenwellOnboarding().seedOnce()) console.log('[Onboarding] Seeded the Evenwell story.');
} catch (error) {
  log.error('[Onboarding] Seeding Evenwell failed:', error);
}
try {
  const added = getEvenwellOnboarding().ensureNarratorsOnce();
  if (added.length) console.log(`[Onboarding] Added the narrator profiles: ${added.join(', ')}.`);
} catch (error) {
  log.error('[Onboarding] Adding the narrator profiles failed:', error);
}
try {
  const dated = getEvenwellOnboarding().ensureStoryDatesOnce();
  if (dated.length) console.log(`[Onboarding] Dated ${dated.reduce((sum, item) => sum + item.count, 0)} Evenwell entries.`);
} catch (error) {
  log.error('[Onboarding] Dating Evenwell entries failed:', error);
}
try {
  const adopted = getEvenwellOnboarding().adoptOrigins();
  if (adopted.length) console.log(`[Onboarding] Recorded where ${adopted.length} Evenwell ${adopted.length === 1 ? 'story' : 'stories'} came from.`);
} catch (error) {
  log.error('[Onboarding] Recording Evenwell origins failed:', error);
}
