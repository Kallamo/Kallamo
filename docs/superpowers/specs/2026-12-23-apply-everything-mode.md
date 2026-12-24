# Apply Everything Mode — Feature Spec

> **Status:** Design input for the implementation plan. No source implementation is included in this document.

## Problem

Automatic mode is not “apply every valid change.” `AUTO_CONFIDENCE = 0.9` is only one gate. A change can still wait because it corrects authored text, changes a belief, touches a drastic or sensitive relationship, records a secret/identity/deceptive knowledge item, has a low operation confidence, or is explicitly marked `forceReview`. Stored Manual and Review policies, workflow Manual filters, resource-maximum rules, new conditions and skills, entity classification and identity doubts, ambiguous entity matches, and missing location containers can also hold work back. Entity-enrichment proposals have a separate `_enrichPending` review path.

The requested behavior is to trust the model enough to auto-apply everything without manually reviewing each turn.

## Decision

Add **Apply Everything** as a fourth **renderer-only** mode. Do not add a fourth `RoleplayUpdatePolicy` SQL enum value and do not raise or replace the Automatic mode `0.9` threshold.

Persist the mode independently:

```sql
ALTER TABLE roleplay_workspace_settings
ADD COLUMN auto_apply_all INTEGER NOT NULL DEFAULT 0
CHECK (auto_apply_all IN (0, 1));
```

Add `RoleplaySettings.autoApplyAll: boolean`. The stored `defaultUpdatePolicy`, each resource/progression/skill/condition policy, and each entity-creation mode remain intact while Apply Everything is active.

## Effective-mode contract

The renderer displays `apply-everything` when `autoApplyAll` is true; otherwise it displays the stored policy. The value `apply-everything` is never written to a stored policy column.

| Stored AI policy | Apply Everything off | Apply Everything on |
| --- | --- | --- |
| `manual` | Model-authored AI work is skipped or filtered out. | Valid model-authored AI work is applied. |
| `review` | AI work waits for approval. | Valid AI work is applied without approval. |
| `automatic` | Clear, sufficiently confident work applies; unclear work waits. | All valid model-authored AI work applies, including low-confidence and `forceReview` work. |

Selecting Apply Everything in any Roleplay policy menu sets `autoApplyAll: true` without rewriting the selected rule's stored policy. Selecting Manual, Review, or Automatic exits Apply Everything and then edits the stored policy as requested. Exiting Apply Everything resumes the stored policies; it does not restore or reject already-applied backlog items.

### Hard limits that remain in force

Apply Everything overrides policy gates, not capability or validity gates:

- Progression `mode: 'off'`, `aiOnlyAdds`, `aiRaises`, and `aiLowers` remain unchanged.
- Skills `enabled: false`, `aiAssigns`, `aiRaises`, `aiLowers`, and `aiCreates` remain unchanged.
- Conditions `enabled: false` and `aiCreates` remain unchanged.
- Resource `aiChangesMaximum: false` remains a prohibition on AI maximum changes.
- Entity-creation `off` remains `off`. Review and Automatic creation modes are treated alike only when Apply Everything is active.
- Locked entity sheets (`data.aiPolicy === 'locked'`) are not enriched or changed.
- Invalid references, missing location containers, ambiguous identities, and unsupported proposals are rejected rather than creating duplicates or homeless records.
- User-provenance narrative events keep their existing behavior. Manual, time, level, threshold, and other non-AI sources are not auto-approved by this mode.

## Narrative behavior

For model-provenance narrative events, Apply Everything bypasses `forceReview`, stored Manual/Review policy gates, the `0.9` event/operation thresholds, authored-correction review, belief review, sensitive relationship review, secret/identity knowledge review, and deceptive-knowledge review. It includes model-authored `originType: 'worldbuild-update'` events, including entity-update suggestions with `forceReview: true`.

Do not use `isModelAuthored` unchanged for this decision: it also excludes `worldbuild-update`. The Apply Everything provenance test is based on `provenanceInterpreter === 'model'` (with the existing default of `model`). User-provenance events continue through the existing review logic.

Pending model-authored narrative events are approved during a drain. User-provenance pending events are not auto-approved.

## Backlog and current-turn drain

On a false-to-true `autoApplyAll` settings transition, drain the existing pending/conflicting AI backlog and all unlocked `_enrichPending` sheet proposals. The drain is idempotent and may be run again safely.

During a turn, drain proposals by exact `provenanceId`. During entity enrichment finalization, also drain Roleplay proposals whose `provenanceId` starts with `entity-update:`. Scope filters are mutually exclusive; an activation drain has no provenance filter.

Drain in this order:

1. Entities and identity merges.
2. Model-authored narrative events.
3. Resources, progression, skills, then conditions.
4. Inventory.
5. Scene changes.

Refresh pending lists between phases and refresh returned change statuses after merges/resolution. A drain report includes applied/rejected counts, refreshed change entries, enrichment counts, and merge records `{ sourceId, targetId }` so the workflow can redirect its local entity maps and introduction lists.

Required workflow timing:

- Immediately after the state proposal transaction, before `fillNewEntitySheets`, `finalScene`, and story handoff.
- After the story event transaction and before maintenance reads; drain again after maintenance/growth.
- On maintenance-only early returns and `closeRoleplayScene`.
- During `enrichEntities` finalization for `entity-update:` proposals and staged sheets.

After provisional entity merges, redirect `narrativeIntroductions`, `referenceIds`, `allowedEntityIds`, and `actorIds` to the surviving IDs. A merged provisional introduction must not be filled again as a new sheet.

## Entity resolution

Automatic entity resolution preserves the caller's `decision` and classification unless a classification doubt requires the alternate reading.

- A unique known match applies to that entity.
- A provisional duplicate is merged onto the unique known match before approval; the entity store's existing reference-repointing code updates Roleplay change tables.
- For match-pending, ambiguous, or conflicting proposals, zero or multiple matches reject without creating duplicates.
- A genuinely new `decision: 'new'` proposal with `identityEstablished: true`, no match, and a valid creation mode may be confirmed.
- Sparse proposals with `identityEstablished: false` are not promoted to persistent entities by this mode.
- Identity updates merge their source into the requested/unique target before approval. Missing source or target rows reject safely.
- Classification doubt uses `otherReading`; an `off` reading is never used to create an entity.
- New and auto-resolved known matches receive scene placement where appropriate. Missing spot/place containers remain invalid.

## Enrichment

When Apply Everything is active, Review and Open sheets apply the already-validated canonical fields, links, lore, and legacy chapter proposals directly and clear `_enrichPending`. Locked sheets remain locked and their staged data is not applied. Reuse the entity store's review-acceptance behavior for backlog cleanup; do not import the source `entities.js` through a compiled `dist-main` relative path.

Both `stageSheetProposals` and the main enrichment branches must honor the mode. Finalization drains `entity-update:` narrative/skill proposals and any remaining unlocked staged sheets.

## UI contract

Add the fourth choice to Narrative State and the shared rule policy menus. Preserve each rule's stored policy while Apply Everything is displayed. `EntityCreationDialog` keeps its three creation modes and explains that Apply Everything treats Review and Automatic alike while Off remains Off.

Include condition changes in the Roleplay pending/recent lists using the existing `conditionChangeItems(config)` helper and `resolveRoleplayConditionChange` resolver. Reload configuration after saving or resolving a change so statuses and pending counts are current.

## Acceptance criteria

- Existing databases default to `autoApplyAll = 0`; saved settings round-trip the flag without changing stored policies.
- Automatic mode still uses `AUTO_CONFIDENCE = 0.9` when Apply Everything is off.
- Apply Everything applies valid model-authored changes across every proposal type, including low-confidence, authored, belief, sensitive relationship, secret/identity, deceptive, and `forceReview` cases.
- User provenance, manual/time/level sources, capability switches, `off` modes, and locked sheets retain their hard-limit behavior.
- Activation drains backlog; current-turn and `entity-update:` drains are provenance-scoped and idempotent.
- Entity matches, provisional duplicates, identity merges, ambiguous proposals, missing rows, and location containers follow the branch contract without duplicates.
- Review/Open enrichment applies and clears pending data; locked sheets do not change.
- The renderer has a fourth UI-only choice, preserves stored policies, and lists/resolves condition changes.
- Migration, unit, workflow, typecheck, build, and full test verification pass.
