export const APPLY_EVERYTHING = 'apply-everything';

export const POLICY_LABEL = {
  manual: 'Manual',
  review: 'Review',
  automatic: 'Automatic',
  [APPLY_EVERYTHING]: 'Apply everything',
  mixed: 'Mixed',
};

export const POLICY_OPTIONS = ['manual', 'review', 'automatic', APPLY_EVERYTHING]
  .map(value => ({ value, label: POLICY_LABEL[value] }));

export const effectivePolicy = (storedPolicy, autoApplyAll) =>
  autoApplyAll ? APPLY_EVERYTHING : storedPolicy;

export function policySelection(storedPolicy, autoApplyAll, selected) {
  return selected === APPLY_EVERYTHING
    ? { autoApplyAll: true, storedPolicy }
    : { autoApplyAll: false, storedPolicy: selected };
}
