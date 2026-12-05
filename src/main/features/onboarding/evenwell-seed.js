const path = require('path');
const crypto = require('crypto');
const story = require('./evenwell-story');
const { NARRATOR_PROFILES } = require('./narrator-profiles');
const { TEXTS_FOLDER } = require('../worldbuild/in-world-texts');
const SEEDED_BY = require('../../../shared/seed-provenance.json');

const PACKAGE_PATH = path.join(__dirname, '..', '..', '..', 'assets', 'onboarding', 'evenwell.klwb');
const SEEDED_KEY = 'onboarding_evenwell_seeded';
const NARRATORS_KEY = 'narrator_profiles_seeded';
const DATES_KEY = 'onboarding_evenwell_story_dates';
const SCOPE = 'onboarding';
const STAGES = new Set(['intro', 'own-character', 'playing']);

const { nextStoryTitle } = require('../workspace/story-title');
const { adoptPackageOrigin } = require('../worldbuild/package-adoption');

// Rooms a world seeded on 2.0.0-beta.1 does not have, so adoption leaves them out of its base.
const ADDED_AFTER_BETA_1 = ['The Common Room', 'The Kitchen', 'The Gallery', 'Room 1', 'Room 2', 'Room 3', 'Room 4', 'Room 5', 'Room 6']
  .map(name => ({ type: 'Locations', name }));
// Memories the package moved to another day. Any other dated memory keeps the day it has.
const MOVED_MEMORIES = [{ from: { year: 50, month: 11, day: 5 }, to: { year: 50, month: 11, day: 7 } }];
const { markPending, clearPending } = require('../workspace/pending-workspaces');

const newId = prefix => `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

// Seeds the Evenwell roleplay and runs its first scene. The world comes from the bundled
// package through the same import as a user's package, so the seed cannot drift from it.
function createEvenwellOnboarding({ db, readPackage, importPayload, roleplay, calendar, setExperienceMode, purgeWorkspace, setBackground = () => {}, worldbuildData = null }) {
  const readState = workspaceId => {
    const row = db.prepare('SELECT valueJson FROM workspace_ui_state WHERE workspaceId = ? AND scope = ?').get(workspaceId, SCOPE);
    try { return row ? JSON.parse(row.valueJson) : null; } catch { return null; }
  };
  const writeState = (workspaceId, value) => db.prepare(`
    INSERT INTO workspace_ui_state (workspaceId, scope, valueJson, updatedAt) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspaceId, scope) DO UPDATE SET valueJson = excluded.valueJson, updatedAt = excluded.updatedAt
  `).run(workspaceId, SCOPE, JSON.stringify(value), Date.now());

  const entityIdsByName = (workspaceId, type) => new Map(db.prepare(
    "SELECT id, canonicalName FROM entities WHERE workspaceId = ? AND type = ? AND status != 'proposed'"
  ).all(workspaceId, type).map(row => [row.canonicalName, row.id]));

  // A profile still in the Library under the same name is reused as it is, model and all.
  function ensureProfile(profile, now) {
    const existing = db.prepare('SELECT id FROM writing_profiles WHERE name = ? ORDER BY last_modified DESC LIMIT 1').get(profile.name);
    if (existing) return existing.id;
    const id = newId('wp');
    db.prepare(`
      INSERT INTO writing_profiles (
        id, name, description, color, apiProfileId, model, temperature, maxTokens,
        systemPrompt, knowledgeFiles, manualMode, manualJson, isAgentic, agenticPrompt, agenticMaxTurns,
        resultChannel, contextWindow, last_modified, syncToCloud
      ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, '[]', 0, '', 1, ?, ?, 'replacement', 8192, ?, 0)
    `).run(id, profile.name, profile.description, profile.color, profile.temperature, profile.maxTokens,
      profile.systemPrompt, profile.agenticPrompt, profile.agenticMaxTurns, now);
    return id;
  }

  // `recent` puts the story first on the launch screen; an update adds it without moving the user's work.
  function seed({ recent = true } = {}) {
    const now = Date.now();
    const workspaceId = newId('chat');
    try {
      const profileIds = NARRATOR_PROFILES.map(profile => ensureProfile(profile, now));
      const profileId = profileIds[0];
      const title = nextStoryTitle(story.WORKSPACE.title, db.prepare('SELECT title FROM chats').all().map(row => row.title));
      db.transaction(() => {
        db.prepare(`
          INSERT INTO chats (
            id, title, description, updatedAt, isPinned, maxContext, archiveThreshold, summarizedIndex,
            activeProfiles, activeWorkflows, backgroundImage, backdropOpacity, userBubbleOpacity, aiBubbleOpacity, memoryBlocks, knowledgeFiles, autoSummarize, syncToCloud
          ) VALUES (?, ?, ?, ?, 0, 128000, 60000, 0, ?, '[]', '', 25, 75, 75, '[]', '[]', 0, 0)
        `).run(workspaceId, title, story.WORKSPACE.description, recent ? now : 0, JSON.stringify(profileIds));
        markPending(db, workspaceId);
      })();
      setExperienceMode(workspaceId, 'roleplay');

      const payload = readPackage(PACKAGE_PATH);
      const result = importPayload(workspaceId, PACKAGE_PATH, payload, { rulesMode: 'replace', confirmed: true });
      if (!result?.success) throw new Error(result?.error || 'The Evenwell package did not import.');

      // The painting of the village on Evenwell's sheet is also the workspace's backdrop.
      const villageRef = (payload.entities || []).find(entity => entity.type === 'Locations' && entity.canonicalName === story.VILLAGE)?.ref;
      const painting = (payload.images || []).find(image => image.kind === 'background' && image.ref === villageRef);
      if (painting) {
        try { setBackground(workspaceId, PACKAGE_PATH, painting.file); }
        catch (error) { console.warn('[Onboarding] The Evenwell backdrop was not set:', error.message); }
      }

      const locationId = entityIdsByName(workspaceId, 'Locations').get(story.LOCATION);
      if (!locationId) throw new Error(`The package has no ${story.LOCATION}.`);
      const system = roleplay();
      // A first story is easier to follow when clear changes apply; secrets and beliefs still wait.
      system.saveSettings(workspaceId, { defaultUpdatePolicy: 'automatic' });
      system.saveScene(workspaceId, { locationId, participantIds: [], nearbyIds: [] });
      const items = entityIdsByName(workspaceId, 'Items');
      const places = entityIdsByName(workspaceId, 'Locations');
      for (const placement of story.PLACEMENTS) {
        const itemId = items.get(placement.item);
        const placeId = places.get(placement.location);
        if (!itemId || !placeId) continue;
        system.proposeInventoryChange({ id: `onboarding-${itemId}-${placeId}`, workspaceId, patch: { itemId, locationId: placeId, quantity: placement.quantity || 1 }, source: 'manual', provenanceId: SEEDED_BY.provenanceId });
      }
      calendar.saveRoleplayClock(db, workspaceId, story.CLOCK);
      // The texts read as spoilers if opened before they turn up in play.
      db.prepare('UPDATE folders SET name = ? WHERE workspaceId = ? AND name = ? AND parentId IS NULL').run(story.TEXTS_FOLDER, workspaceId, TEXTS_FOLDER);
      // What the package wrote stays authored, so it edits and exports like any entry, but reads as Kallamo's.
      db.prepare("UPDATE narrative_events SET provenance_interpreter_id = ? WHERE workspace_id = ? AND provenance_interpreter = 'user' AND provenance_interpreter_id IS NULL")
        .run(SEEDED_BY.interpreterId, workspaceId);
      writeState(workspaceId, { story: story.STORY_ID, stage: 'intro', profileId });
      clearPending(db, workspaceId);
      return workspaceId;
    } catch (error) {
      try { purgeWorkspace(db, workspaceId); clearPending(db, workspaceId); } catch { /* the original error matters more */ }
      throw error;
    }
  }

  // Once per install, so a narrator the user deletes stays deleted.
  function ensureNarratorsOnce() {
    if (db.prepare('SELECT value FROM settings WHERE key = ?').get(NARRATORS_KEY)) return [];
    const now = Date.now();
    const missing = NARRATOR_PROFILES.filter(profile => !db.prepare('SELECT 1 FROM writing_profiles WHERE name = ?').get(profile.name));
    db.transaction(() => {
      missing.forEach(profile => ensureProfile(profile, now));
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, '1')").run(NARRATORS_KEY);
    })();
    return missing.map(profile => profile.name);
  }

  // Evenwell worlds seeded before Facts and memories had story days. Once per install, each entry
  // still as the package wrote it takes the package's day.
  function ensureStoryDatesOnce() {
    if (db.prepare('SELECT value FROM settings WHERE key = ?').get(DATES_KEY)) return [];
    const workspaces = worldbuildData ? storyWorkspaces() : [];
    const updated = [];
    if (workspaces.length) {
      const payload = readPackage(PACKAGE_PATH);
      for (const workspaceId of workspaces) {
        try {
          const count = applyStoryDates(workspaceId, payload);
          if (count) updated.push({ workspaceId, count });
        } catch (error) {
          console.warn('[Onboarding] An Evenwell story kept its undated entries:', error.message);
        }
      }
    }
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, '1')").run(DATES_KEY);
    return updated;
  }

  const storyWorkspaces = () => db.prepare('SELECT workspaceId, valueJson FROM workspace_ui_state WHERE scope = ?').all(SCOPE)
    .filter(row => { try { return JSON.parse(row.valueJson)?.story === story.STORY_ID; } catch { return false; } })
    .map(row => row.workspaceId);

  const sameDay = (left, right) => Boolean(left && right) && left.year === right.year && left.month === right.month && left.day === right.day;

  function applyStoryDates(workspaceId, payload) {
    const datedFacts = new Map((payload.facts?.entries || []).filter(fact => fact.occurredOn).map(fact => [fact.title, fact]));
    const facts = worldbuildData.listWorldFacts(workspaceId)
      .filter(fact => fact.source === 'manual' && !fact.managed && !fact.occurredOn)
      .filter(fact => datedFacts.get(fact.title)?.statement === fact.statement);

    // Memories are found by their owner's name and their words; a reworded or redated one is the player's.
    const packaged = new Map((payload.entities || []).map(entity => [entity.ref, entity]));
    const memories = [];
    const bySubject = new Map();
    for (const entry of payload.knowledge?.entries || []) {
      if (entry.kind !== 'memory' || !entry.occurredOn) continue;
      const owner = packaged.get(entry.subjectRef);
      const subjectId = owner && entityIdsByName(workspaceId, owner.type).get(owner.canonicalName);
      if (!subjectId) continue;
      if (!bySubject.has(subjectId)) bySubject.set(subjectId, worldbuildData.getSubjectKnowledge(workspaceId, subjectId).memories || []);
      const current = bySubject.get(subjectId).find(memory => memory.summary === entry.summary && memory.origin?.kind === 'authored');
      if (!current || sameDay(current.occurredOn, entry.occurredOn)) continue;
      if (current.occurredOn && !MOVED_MEMORIES.some(move => sameDay(current.occurredOn, move.from) && sameDay(entry.occurredOn, move.to))) continue;
      memories.push({ subjectId, current, occurredOn: entry.occurredOn });
    }
    if (!facts.length && !memories.length) return 0;

    const before = db.prepare('SELECT COALESCE(MAX(rowid), 0) AS last FROM narrative_events').get().last;
    db.transaction(() => worldbuildData.withStoryBatch(workspaceId, () => {
      for (const fact of facts) {
        worldbuildData.saveWorldFact({
          workspaceId,
          existingId: fact.id,
          entry: { title: fact.title, statement: fact.statement, relatedEntityIds: fact.relatedEntityIds, occurredOn: datedFacts.get(fact.title).occurredOn },
        });
      }
      for (const { subjectId, current, occurredOn } of memories) {
        worldbuildData.writeSubjectEntry({
          workspaceId, subjectId, kind: 'memory', existingId: current.id,
          entry: { summary: current.summary, category: current.category, accessibility: current.accessibility, occurredOn },
        });
      }
      // The day is the package's, so the revision reads as Kallamo's like the entry it dates.
      db.prepare("UPDATE narrative_events SET provenance_interpreter_id = ? WHERE rowid > ? AND workspace_id = ? AND provenance_interpreter = 'user' AND provenance_interpreter_id IS NULL")
        .run(SEEDED_BY.interpreterId, before, workspaceId);
    }))();
    return facts.length + memories.length;
  }

  // Once per install, fresh or updated; deleting the story never brings it back on its own.
  function seedOnce() {
    if (db.prepare('SELECT value FROM settings WHERE key = ?').get(SEEDED_KEY)) return null;
    const workspaceId = seed({ recent: Boolean(db.isFreshInstall) });
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, '1')").run(SEEDED_KEY);
    return workspaceId;
  }

  // A world seeded without a package identity gets the origin a seed records, so a later Evenwell
  // can update it. Only origin and uid rows are written; the story is left as it is.
  function adoptOrigins() {
    const stories = db.prepare('SELECT workspaceId, valueJson FROM workspace_ui_state WHERE scope = ?').all(SCOPE)
      .filter(row => { try { return JSON.parse(row.valueJson)?.story === story.STORY_ID; } catch { return false; } })
      .map(row => row.workspaceId)
      .filter(workspaceId => !db.prepare('SELECT 1 FROM worldbuild_package_origins WHERE workspace_id = ?').get(workspaceId));
    if (!stories.length || !worldbuildData) return [];
    const payload = readPackage(PACKAGE_PATH);
    if (!payload?.packageId) return [];
    const adopted = [];
    for (const workspaceId of stories) {
      try {
        const result = adoptPackageOrigin({ db, worldbuildData, workspaceId, payload, addedLater: ADDED_AFTER_BETA_1 });
        if (result) adopted.push({ workspaceId, ...result });
      } catch (error) {
        console.warn('[Onboarding] An Evenwell story kept no origin:', error.message);
      }
    }
    return adopted;
  }

  let packagedNames = null;
  const isPackaged = name => {
    if (!packagedNames) packagedNames = new Set((readPackage(PACKAGE_PATH).entities || []).map(entity => entity.canonicalName));
    return packagedNames.has(name);
  };

  // Characters the player made here can be picked too, beside the written cast.
  function getStory(workspaceId) {
    const state = readState(workspaceId);
    if (state?.story !== story.STORY_ID) return null;
    const ids = entityIdsByName(workspaceId, 'Characters');
    const settings = roleplay().getSettings(workspaceId);
    const rows = db.prepare("SELECT id, canonicalName, lore, data FROM entities WHERE workspaceId = ? AND type = 'Characters' AND status != 'proposed' ORDER BY createdAt")
      .all(workspaceId)
      .map(row => {
        let data = {};
        try { data = JSON.parse(row.data || '{}'); } catch { data = {}; }
        return { ...row, data };
      });
    // The card shows the sheet's opening line of appearance, so edits in the Worldbuild show up here.
    const lookOf = data => String(data.appearance || '').replace(/\|\|[\s\S]*?\|\|/g, '').trim().match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] || '';
    const lookById = new Map(rows.map(row => [row.id, lookOf(row.data)]));
    const created = rows
      .filter(row => !isPackaged(row.canonicalName))
      .map(({ id, canonicalName, lore, data }) => {
        const about = String(data.personality || lore || '').replace(/\|\|[\s\S]*?\|\|/g, '').trim();
        return {
          name: canonicalName, short: canonicalName.split(/\s+/)[0], age: data.age ? String(data.age) : '', role: 'Your character', icon: 'user',
          intro: about.length > 260 ? `${about.slice(0, 260).replace(/\s+\S*$/, '')}…` : about,
          look: lookById.get(id), start: story.NEWCOMER.start, entityId: id, own: true,
        };
      });
    return {
      id: story.STORY_ID,
      stage: STAGES.has(state.stage) ? state.stage : 'intro',
      profileId: state.profileId || null,
      playerId: settings.playerEntityId,
      intro: story.INTRO,
      narrators: story.NARRATORS,
      world: story.WORLD,
      newcomer: story.NEWCOMER,
      cast: [
        ...story.CAST
          .filter(member => ids.has(member.name))
          .map(({ opening, companion, ...member }) => ({ ...member, entityId: ids.get(member.name), look: lookById.get(ids.get(member.name)) || '' })),
        ...created,
      ],
    };
  }

  function setStage(workspaceId, stage) {
    const state = readState(workspaceId);
    if (state?.story !== story.STORY_ID || !STAGES.has(stage)) return getStory(workspaceId);
    writeState(workspaceId, { ...state, stage });
    return getStory(workspaceId);
  }

  // The chosen character and their companion are in the scene; the rest of the room is nearby.
  function begin(workspaceId, entityId) {
    const state = readState(workspaceId);
    if (state?.story !== story.STORY_ID) throw new Error('This workspace has no onboarding story.');
    const entity = db.prepare("SELECT id, canonicalName FROM entities WHERE id = ? AND workspaceId = ? AND type = 'Characters'").get(entityId, workspaceId);
    if (!entity) throw new Error('Choose a character from this world.');
    const member = story.CAST.find(item => item.name === entity.canonicalName) || null;
    const ids = entityIdsByName(workspaceId, 'Characters');
    const companionId = ids.get(member ? member.companion : story.NEWCOMER_COMPANION) || null;
    const participantIds = [entity.id, companionId].filter(Boolean);
    const nearbyIds = story.IN_ROOM.map(name => ids.get(name)).filter(id => id && !participantIds.includes(id));

    const system = roleplay();
    system.saveSettings(workspaceId, { playerEntityId: entity.id });
    system.saveScene(workspaceId, { participantIds, nearbyIds });

    const profile = db.prepare('SELECT name, color FROM writing_profiles WHERE id = ?').get(state.profileId || '')
      || { name: NARRATOR_PROFILES[0].name, color: NARRATOR_PROFILES[0].color };
    const now = Date.now();
    const message = {
      id: newId('msg'),
      chatId: workspaceId,
      role: 'ai',
      content: member ? member.opening : story.newcomerOpening(entity.canonicalName),
      aiName: profile.name,
      aiColor: profile.color,
      debugNotice: '',
      attachedFiles: '[]',
      createdAt: now,
    };
    db.transaction(() => {
      db.prepare(`
        INSERT INTO messages (id, chatId, role, content, aiName, aiColor, debugNotice, attachedFiles, createdAt, thread)
        VALUES (@id, @chatId, @role, @content, @aiName, @aiColor, @debugNotice, @attachedFiles, @createdAt, 'roleplay')
      `).run(message);
      db.prepare('UPDATE chats SET updatedAt = ? WHERE id = ?').run(now, workspaceId);
      // The opening shows the place and hour above it, like every reply after it.
      const locationId = entityIdsByName(workspaceId, 'Locations').get(story.LOCATION) || null;
      calendar.applyRoleplayTurnFrame(db, { workspaceId, originId: message.id, startLocationId: locationId, endLocationId: locationId, timeAdvance: null });
      writeState(workspaceId, { ...state, stage: 'playing' });
    })();
    return { message, story: getStory(workspaceId) };
  }

  const isStory = workspaceId => readState(workspaceId)?.story === story.STORY_ID;

  return { seed, seedOnce, ensureNarratorsOnce, ensureStoryDatesOnce, adoptOrigins, getStory, setStage, begin, isStory };
}

module.exports = { createEvenwellOnboarding };
