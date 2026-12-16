import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { shouldStopEntityUpdates, entityUpdateStopReason } = require('../../src/main/features/worldbuild/entity-update-resilience');
const { describeConnectionFailure } = require('../../src/main/features/llm/llm.service');

const timeout = () => {
  const cause = Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' });
  return describeConnectionFailure(new TypeError('fetch failed', { cause }));
};

describe('entity update circuit breaker', () => {
  test('stops at the third consecutive structured failure and remains stopped', () => {
    expect([0, 2, 3, 4].map(shouldStopEntityUpdates)).toEqual([false, false, true, true]);
  });

  test('stops at the first connection failure, a timeout included', () => {
    expect(entityUpdateStopReason({ consecutiveStructuredFailures: 0, lastError: timeout() })).toBe('connection');
  });

  test('an ordinary error neither stops the run nor counts as a lost connection', () => {
    expect(entityUpdateStopReason({ consecutiveStructuredFailures: 1, lastError: new Error('Unexpected value') })).toBeNull();
    expect(entityUpdateStopReason({ consecutiveStructuredFailures: 3, lastError: new Error('invalid json') })).toBe('format');
  });
});
