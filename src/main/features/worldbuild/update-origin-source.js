// What an Update entities change was read from decides whether a new story keeps it:
// the chat is the story's, documents, workspace files and an import build the world.
const WORLD_SOURCES = new Set(['document', 'chat_kb', 'import_source']);

// Import passages are deleted once read, so their id is all that is left of where they came from.
function chunkSource(db) {
  const ownerOf = db.prepare('SELECT ownerType FROM knowledge_chunks WHERE id = ?');
  return id => ownerOf.get(id)?.ownerType || (String(id).startsWith('import_') ? 'import_source' : null);
}

// A passage no longer found, or none at all, says nothing about the story.
function readFromStory(sources) {
  return sources.some(source => source && !WORLD_SOURCES.has(source));
}

module.exports = { chunkSource, readFromStory };
