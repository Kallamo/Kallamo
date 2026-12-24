import { describe, expect, test } from 'vitest';
import {
  APPLY_EVERYTHING, POLICY_OPTIONS, effectivePolicy, policySelection,
} from '../../src/renderer/features/configuration/roleplay/policy-mode';
import { conditionChangeItems } from '../../src/renderer/features/roleplay/changeKinds';
import { POLICY_OPTIONS as SHARED_POLICY_OPTIONS } from '../../src/renderer/features/configuration/roleplay/RulesParts.jsx';

describe('Apply Everything renderer policy mode', () => {
  test('shows the fourth mode without overwriting the stored policy', () => {
    expect(effectivePolicy('manual', true)).toBe(APPLY_EVERYTHING);
    expect(policySelection('manual', false, APPLY_EVERYTHING))
      .toEqual({ autoApplyAll: true, storedPolicy: 'manual' });
    expect(policySelection('manual', true, 'review'))
      .toEqual({ autoApplyAll: false, storedPolicy: 'review' });
    expect(POLICY_OPTIONS.map(option => option.value))
      .toEqual(['manual', 'review', 'automatic', APPLY_EVERYTHING]);
    expect(SHARED_POLICY_OPTIONS).toEqual(POLICY_OPTIONS);
  });

  test('maps condition changes for Narrative State review', () => {
    const items = conditionChangeItems({
      conditions: { catalog: [{ id: 'bleeding', name: 'Bleeding' }] },
      conditionChanges: [{ id: 'change-one', conditionId: 'bleeding', kind: 'start', status: 'pending' }],
    });
    expect(items).toEqual([expect.objectContaining({ kind: 'condition', conditionName: 'Bleeding' })]);
  });
});
