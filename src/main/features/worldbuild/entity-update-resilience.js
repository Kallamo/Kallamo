const { isConnectionFailure } = require('../llm/llm.service');

const STRUCTURED_FAILURE_LIMIT = 3;

function shouldStopEntityUpdates(consecutiveStructuredFailures) {
  return consecutiveStructuredFailures >= STRUCTURED_FAILURE_LIMIT;
}

// Every sheet after a lost connection fails the same way, and a model that never answers costs
// the whole request timeout each time, so the run stops at the first one and leaves the rest pending.
function entityUpdateStopReason({ consecutiveStructuredFailures, lastError = null }) {
  if (lastError && isConnectionFailure(lastError)) return 'connection';
  if (shouldStopEntityUpdates(consecutiveStructuredFailures)) return 'format';
  return null;
}

module.exports = { STRUCTURED_FAILURE_LIMIT, shouldStopEntityUpdates, entityUpdateStopReason };
