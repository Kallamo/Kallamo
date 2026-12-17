// A short name made of whole words of a longer one, as "Selka" of Selka Venn, most often
// means the same entity under a shorter name.

const { foldText } = require('./text-fold');

const wordsOf = value => foldText(value).split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);

function isPartOf(part, whole) {
  if (!part.length || part.length >= whole.length) return false;
  for (let start = 0; start + part.length <= whole.length; start++) {
    if (part.every((word, offset) => whole[start + offset] === word)) return true;
  }
  return false;
}

/** The entities of `type` whose name or an alias holds `name` as whole words, in order. */
function entitiesNamedInPart(name, type, entities) {
  const part = wordsOf(name);
  return entities.filter(entity => entity.type === type
    && [entity.canonicalName, ...(entity.aliases || [])].some(full => isPartOf(part, wordsOf(full))));
}

module.exports = { entitiesNamedInPart };
