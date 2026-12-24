# Apply Everything Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a fourth Apply Everything mode that auto-applies every valid model-authored Roleplay change without manually reviewing turns, while preserving stored policies and all hard capability limits.

**Architecture:** Persist a separate `autoApplyAll` workspace flag and expose `apply-everything` only in the renderer. Apply valid new proposals immediately where the existing resolvers can do so, and use one idempotent drain for pending backlog, current-turn proposals, entity merges, and enrichment leftovers. Keep the stored Manual/Review/Automatic policies unchanged and leave Automatic's `AUTO_CONFIDENCE = 0.9` behavior untouched when the flag is off.

**Tech Stack:** Electron, better-sqlite3, TypeScript narrative runtime, JavaScript workflow runner, React renderer, Vitest.

**Spec:** [Apply Everything feature spec](../specs/2026-12-23-apply-everything-mode.md)

## Global Constraints

- `RoleplayUpdatePolicy` remains exactly `'manual' | 'review' | 'automatic'`; there is no fourth SQL enum value.
- `autoApplyAll` is a boolean in `RoleplaySettings`, stored as `roleplay_workspace_settings.auto_apply_all INTEGER NOT NULL DEFAULT 0 CHECK (auto_apply_all IN (0, 1))`.
- Automatic mode retains `AUTO_CONFIDENCE = 0.9`; Apply Everything does not lower, raise, or replace that threshold.
- Only `provenanceInterpreter === 'model'` (including the existing default of `'model'`) bypasses narrative review. User-provenance events retain their existing behavior.
- The entity-enrichment provenance prefix is exactly `entity-update:`.
- Drain order is entities/identity merges, model-authored narrative events, resources, progression, skills, conditions, inventory, then scene changes. Refresh pending lists between phases and refresh returned statuses after merges and resolutions.
- Progression `mode: 'off'`, `aiOnlyAdds`, `aiRaises`, and `aiLowers` remain unchanged.
- Skills `enabled: false`, `aiAssigns`, `aiRaises`, `aiLowers`, and `aiCreates` remain unchanged.
- Conditions `enabled: false` and `aiCreates` remain unchanged.
- Resource `aiChangesMaximum: false` remains a prohibition on AI maximum changes.
- Entity-creation `off` remains `off`; Review and Automatic creation modes are treated alike only while Apply Everything is active.
- Locked sheets (`data.aiPolicy === 'locked'`) are not enriched or changed.
- Invalid or ambiguous proposals reject rather than creating duplicates or homeless locations.
- Sparse entities with `identityEstablished: false` are not promoted automatically.
- Manual, time, level, threshold, and other non-AI sources are not auto-approved by this mode.
- Do not import source `entities.js` through a compiled `dist-main` relative path; inject the existing entity store into the drain.
- Use GitHub CLI with network permission. Never start or restart Molfar Vertep as a hidden, headless, or invisible background process.
- Do not implement source changes until the user reviews this plan and chooses Subagent-driven or Native execution.

## Review Focus

- A stored Manual or Review policy is displayed as Apply Everything without being rewritten; choosing Manual/Review/Automatic afterward exits the flag and resumes that stored policy. **Test:** Task 1 settings round-trip and Task 8 policy-selection tests.
- Low-confidence, authored, belief, sensitive-relationship, secret/identity, deceptive, and `forceReview` model events apply, but the same user-provenance event still reviews. **Test:** Task 2 `applies every review gate only for model provenance`.
- A provisional duplicate merges onto a unique known match; zero or multiple matches reject without a duplicate; a spot/place without a valid container rejects. **Test:** Task 4 entity branch tests and Task 5 merged-status refresh test.
- Superseded/deleted origins and manual/time/level/threshold sources do not get auto-approved. **Test:** Task 5 `skips inactive origins and non-AI sources`.
- Locked sheets and every capability switch remain hard limits even when Apply Everything is on. **Test:** Task 3 capability matrix and Task 7 locked-sheet test.

---

## Feature Contract

### Effective mode and stored policies

The renderer displays `apply-everything` when `autoApplyAll` is true; otherwise it displays the stored policy. The value `apply-everything` is never written to `default_update_policy`, a resource `update_policy`, progression/skill/condition config, or an entity-creation mode.

| Stored AI policy | Apply Everything off | Apply Everything on |
| --- | --- | --- |
| `manual` | Model-authored AI work is skipped or filtered out. | Valid model-authored AI work is applied. |
| `review` | AI work waits for approval. | Valid AI work is applied without approval. |
| `automatic` | Clear, sufficiently confident work applies; unclear work waits. | All valid model-authored AI work applies, including low-confidence and `forceReview` work. |

Selecting Apply Everything in any Roleplay policy menu sets `autoApplyAll: true` without rewriting the selected rule's stored policy. Selecting Manual, Review, or Automatic exits Apply Everything and then edits the stored policy as requested. Exiting Apply Everything resumes the stored policies; it does not restore or reject already-applied backlog items.

### Backlog lifecycle and scopes

- A false-to-true `autoApplyAll` transition drains the existing pending/conflicting AI backlog and every unlocked `_enrichPending` sheet proposal. A true-to-true save does not drain again; a true-to-false save does not reject or restore anything.
- Backlog and scoped drains include only pending/conflicting entity changes, pending mechanics changes, and proposed narrative events. Terminal rows are idempotent no-ops.
- Use the primary evidence origin (`ordinal = 0`) for narrative lifecycle, matching `NarrativeStateSystem.listEvents`. A missing lifecycle row means active. Skip an origin whose lifecycle is `superseded` or `deleted`; leave its pending rows for the existing replacement/restoration path. Apply the same active-origin rule to entity and mechanics rows with a `provenance_id`.
- `backlog: true` has no provenance filter. `provenanceId` is an exact match. `provenancePrefix` is a prefix match. The provenance filters are mutually exclusive, and a scoped drain requires one of them.
- Every drain first reads `RoleplaySystem.getSettings(workspaceId).autoApplyAll`. When it is false, the drain returns an empty report and resolves nothing; workflow calls are safe no-ops in Manual, Review, and Automatic modes.
- Current-turn drains run by exact `provenanceId`. Entity-enrichment finalization additionally drains `provenancePrefix: 'entity-update:'` and remaining unlocked staged sheets.
- AI rows with a null provenance id may participate only in an unscoped backlog drain; exact and prefix scopes cannot match them.

### Drain report

```ts
export interface ApplyEverythingReport {
  applied: number;
  rejected: number;
  changes: Array<{
    kind: 'entity' | 'narrative' | 'resource' | 'progress' | 'skill' | 'condition' | 'inventory' | 'scene';
    id: string;
    status: string;
    entityId?: string | null;
  }>;
  enrichment: {
    accepted: number;
    acceptedIds: string[];
    fields: number;
    lore: number;
    links: number;
    chapters: number;
    skipped: number;
  };
  merges: Array<{ sourceId: string; targetId: string }>;
}

export function drainApplyEverything(
  db: Database.Database,
  workspaceId: string,
  options: {
    entitiesStore: ApplyEverythingEntitiesStore;
    backlog?: boolean;
    provenanceId?: string;
    provenancePrefix?: string;
    enrichmentOnly?: boolean;
  }
): ApplyEverythingReport;
```

```ts
export interface ApplyEverythingEntitiesStore {
  listEntities(options: { workspaceId: string }): Array<{
    id: string;
    status: string;
    data?: Record<string, unknown>;
  }>;
  mergeEntity(sourceId: string, targetId: string): unknown;
  bulkAcceptEnrichUpdates(workspaceId: string, ids: string[]): {
    accepted: number;
    fields: number;
    lore: number;
    links: number;
    chapters: number;
    skipped: number;
  };
}
```

`applied` and `rejected` count transitions made by this drain, not rows that were already terminal. `changes` is refreshed after every phase so callers never use stale statuses. `acceptedIds` lets `enrichEntities` move accepted sheets out of `stagedIds` and into `updatedIds`. A second identical drain returns zero new transitions and the same refreshed state.

The flag-off empty report has `applied: 0`, `rejected: 0`, `changes: []`, zeroed enrichment counts with `acceptedIds: []`, and `merges: []`.

### Entity resolution

Automatic entity resolution preserves the caller's `decision` and classification unless a classification doubt requires the alternate reading.

| Situation | Apply Everything result |
| --- | --- |
| Unique known exact match | Apply to that entity; do not create another row. |
| Provisional duplicate with a unique known match | Merge the provisional source into the match, record `{sourceId,targetId}`, then approve the redirected change. |
| Match-pending, `decision: 'ambiguous'`, or `decision: 'conflicting'` with zero or multiple possible matches | Reject; never create a duplicate. |
| Match-pending, `decision: 'ambiguous'`, or `decision: 'conflicting'` with one possible match | Apply to that existing entity; never create a duplicate. |
| Genuinely new `decision: 'new'`, `identityEstablished: true`, no match, valid creation mode, and valid container | Confirm or revive the entity and apply starting-profile data. |
| `identityEstablished: false` | Reject; do not promote a sparse description to a persistent entity. |
| Identity update with a unique requested/unique target | Merge the source into the target before approval; missing source or target rows reject safely. |
| Classification doubt | Use the caller's reading when its creation mode is not `off`; if that reading is `off`, use `otherReading` only when the alternate mode is Review/Automatic. If neither reading is enabled, reject. Never create from an `off` reading. |
| Spot/place without a confirmed `insideId` container | Reject; never create a homeless location. |

For a doubtful proposal whose current reading is enabled, keep that reading. If the current reading is `off`, switch to `otherReading`, clear `classificationDoubt`, and use the alternate creation mode. A Review or Automatic mode is allowed under Apply Everything; `off` is never allowed.

When resolving a provisional duplicate, first look for a unique confirmed exact match and exclude every provisional source from that target set. If there is no confirmed match, use the existing active-story match set; zero or multiple candidates reject. This prevents two provisional duplicates from being mistaken for an ambiguous known match and ensures the drain converges on one confirmed entity.

### Enrichment

When Apply Everything is active, Review and Open sheets apply the already-validated canonical fields, links, lore, and legacy chapter proposals directly and clear `_enrichPending`. Locked sheets remain locked and their staged data is not applied. Reuse `entitiesStore.bulkAcceptEnrichUpdates` for backlog cleanup.

Drain enrichment backlog before entity merges because `mergeEntity` strips internal `_enrichPending` data. The five Roleplay phases then run in the specified order. Enrichment finalization runs after the `entity-update:` drain and again accepts any remaining unlocked staged sheets.

## File Map

- Create `src/main/features/narrative/apply-everything.ts`: scoped backlog drain, report types, lifecycle filters, enrichment cleanup, and merge reporting.
- Modify `src/main/database/migrations.js`: append the `roleplay_apply_everything_v1` migration.
- Modify `src/main/features/narrative/roleplay-system.ts`: settings flag, resource/inventory/scene policy bypasses, and refreshed change reads.
- Modify `src/main/features/narrative/roleplay-progression.ts`, `roleplay-skills.ts`, and `roleplay-conditions.ts`: proposal-time Apply Everything behavior without changing capability switches.
- Modify `src/main/features/narrative/narrative-state.ts`: model-provenance Apply Everything decision and event lookup for the drain.
- Modify `src/main/features/narrative/narrative-quality.ts`: bypass confidence-only quality rejections while retaining taxonomy and validity checks.
- Modify `src/main/features/narrative/narrative-entities.ts`: entity context flag and `applyEverythingChange` merge/approval branch.
- Modify `src/main/features/narrative/starting-profile.ts`: Manual policy exclusions yield to Apply Everything while capability switches remain.
- Modify `src/main/workflow-runner.js`: pass the flag through workflow filters and `createEvent` calls, drain at turn/enrichment/close boundaries, and redirect handoff references.
- Modify `src/main/ipc-handlers.js`: detect false-to-true settings activation and invoke the backlog drain; reuse the existing condition/entity/narrative resolvers.
- Modify `src/main/features/workspace/new-story.js`: copy `autoApplyAll` with the other Roleplay settings.
- Create `src/renderer/features/configuration/roleplay/policy-mode.js`: pure effective-mode and policy-selection helpers.
- Modify `src/renderer/components/RoleplayModeSection.jsx` and `src/renderer/features/configuration/roleplay/NarrativeStateSection.jsx`: fourth mode, condition list/resolver, and configuration reloads.
- Modify `RulesParts.jsx`, `ProgressionSection.jsx`, `ResourceModal.jsx`, `ResourcesSection.jsx`, `SkillsSection.jsx`, `ConditionsSection.jsx`, `EntityCreationDialog.jsx`, and `src/renderer/features/worldbuild/WorldbuildRules.jsx`: thread the UI-only mode through every policy menu and modal.
- Create `tests/narrative/apply-everything.test.ts`: migration, narrative, mechanics, entity, drain, lifecycle, and enrichment unit coverage.
- Create `tests/narrative/apply-everything-workflow.test.ts`: workflow timing and handoff integration coverage.
- Create `tests/renderer/policy-mode.test.ts`: pure renderer policy and condition-list coverage.
- Modify `tests/database/new-story.test.ts`: verify the flag is copied to a new story.

## Task 1: Persist the independent flag

**Files:**
- Modify: `src/main/database/migrations.js`
- Modify: `src/main/features/narrative/roleplay-system.ts`
- Modify: `src/main/features/workspace/new-story.js`
- Test: `tests/narrative/apply-everything.test.ts`
- Test: `tests/database/new-story.test.ts`

**Interfaces:**
- Consumes: existing `RoleplaySystem.getSettings` and `saveSettings`.
- Produces: `RoleplaySettings.autoApplyAll: boolean`, readable and writable without changing any stored policy.

- [ ] **Step 1: Write the failing settings and migration tests**

```ts
test('Apply Everything persists independently of stored policies', () => {
  const roleplay = new RoleplaySystem(db);
  roleplay.saveSettings(WORKSPACE, {
    defaultUpdatePolicy: 'manual',
    entityCreation: { ...DEFAULT_ENTITY_CREATION_POLICY, factions: 'off' },
  });
  const saved = roleplay.saveSettings(WORKSPACE, { autoApplyAll: true });
  expect(saved).toMatchObject({
    autoApplyAll: true,
    defaultUpdatePolicy: 'manual',
    entityCreation: expect.objectContaining({ factions: 'off' }),
  });
  expect(roleplay.getSettings(WORKSPACE).autoApplyAll).toBe(true);
  expect(db.prepare("SELECT auto_apply_all FROM roleplay_workspace_settings WHERE workspace_id = ?").get(WORKSPACE))
    .toEqual({ auto_apply_all: 1 });
});
```

Add a migration test that stops before `roleplay_apply_everything_v1`, runs the remaining migrations, and asserts the new column defaults to `0` and rejects values other than `0` or `1`.

- [ ] **Step 2: Run the tests and verify the new assertions fail**

Run: `npm test -- tests/narrative/apply-everything.test.ts tests/database/new-story.test.ts`
Expected: FAIL because `autoApplyAll` and `auto_apply_all` do not exist yet.

- [ ] **Step 3: Append the migration and thread the settings column**

```js
{
  id: 'roleplay_apply_everything_v1',
  up: (db) => db.exec(`
    ALTER TABLE roleplay_workspace_settings
    ADD COLUMN auto_apply_all INTEGER NOT NULL DEFAULT 0
    CHECK (auto_apply_all IN (0, 1));
  `)
}
```

Add `autoApplyAll: boolean` to `RoleplaySettings`; hydrate it with `Number(row?.auto_apply_all ?? 0) === 1`; include `auto_apply_all` in both the insert and update statements of `saveSettings`; normalize writes with `next.autoApplyAll ? 1 : 0`. In `copyStoryStart`, pass `autoApplyAll: settings.autoApplyAll` to the target `saveSettings` call. Do not add the flag to `RoleplayRulesPackage`.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `npm test -- tests/narrative/apply-everything.test.ts tests/database/new-story.test.ts`
Expected: PASS, including the new-story copy assertion.

- [ ] **Step 5: Commit**

```bash
git add src/main/database/migrations.js src/main/features/narrative/roleplay-system.ts src/main/features/workspace/new-story.js tests/narrative/apply-everything.test.ts tests/database/new-story.test.ts
git commit -m "persist Apply Everything mode"
```

## Task 2: Bypass narrative review gates for model provenance

**Files:**
- Modify: `src/main/features/narrative/narrative-state.ts`
- Modify: `src/main/features/narrative/narrative-quality.ts`
- Test: `tests/narrative/apply-everything.test.ts`

**Interfaces:**
- Consumes: `RoleplaySettings.autoApplyAll` supplied by workflow callers in Task 6.
- Produces: `CreateEventInput.autoApplyAll?: boolean` and `QualityContext.applyEverything?: boolean`.

- [ ] **Step 1: Write the failing narrative gate test**

```ts
test('applies every review gate only for model provenance', () => {
  const event = {
    type: 'revelation', description: 'A secret is revealed.', excerpt: 'A secret is revealed.',
    participantIds: ['elias'], confidence: 0.42,
    operations: [{
      type: 'knowledge', subjectId: 'elias',
      proposition: { subjectId: 'guild', predicate: 'forged-ledger', object: 'The guild ledger is forged.' },
      category: 'secret', acquisition: 'participant', confidence: 0.2, authored: true,
    }],
  };
  const applied = system.createEvent({
    ...input('apply-all-model', event), updatePolicy: 'manual', autoApplyAll: true, forceReview: true,
  });
  expect(applied.decision).toBe('automatic');
  expect(applied.record?.status).toBe('approved');

  const user = system.createEvent({
    ...input('apply-all-user', event), updatePolicy: 'manual', autoApplyAll: true,
    provenanceInterpreter: 'user',
  });
  expect(user.record?.status).toBe('proposed');
});
```

Include an `originType: 'worldbuild-update'`, `forceReview: true` case and an Automatic-mode-off control case. The control must still show `requiresReview` behavior and the `0.9` threshold.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/narrative/apply-everything.test.ts`
Expected: FAIL because `autoApplyAll` is not part of `CreateEventInput` and the event remains proposed or skipped.

- [ ] **Step 3: Implement the provenance-aware decision**

```ts
function applyEverything(input: CreateEventInput): boolean {
  return input.autoApplyAll === true
    && (input.provenanceInterpreter ?? 'model') === 'model';
}
```

At the start of `createEventWithNotes`, skip `manual-policy` only when `!applyEverything(input0)`. Pass `applyEverything: applyEverything(input)` into `reviewExtractedOperations`. Choose `decision = 'automatic'` when `applyEverything(input)` is true; otherwise retain the existing `forceReview`, stored Review policy, and `requiresReview` expression. Do not change `isModelAuthored`; Worldbuild updates still use their deliberate non-taxonomy path.

In `narrative-quality.ts`, add `applyEverything?: boolean` to `QualityContext`. Guard only the knowledge-confidence and relationship-event-confidence rejections with `!context.applyEverything`; retain proposition, category, cause, self-reference, salience, budget, and contract validation. In `buildOperations`, guard the knowledge `MIN_KNOWLEDGE_CONFIDENCE` early return with `!applyEverything(input)`.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `npm test -- tests/narrative/apply-everything.test.ts tests/narrative/narrative-state.test.ts tests/narrative/narrative-quality.test.ts`
Expected: PASS; existing Automatic tests remain unchanged and green.

- [ ] **Step 5: Commit**

```bash
git add src/main/features/narrative/narrative-state.ts src/main/features/narrative/narrative-quality.ts tests/narrative/apply-everything.test.ts
git commit -m "apply all model narrative changes"
```

## Task 3: Apply mechanics proposals while preserving capability limits

**Files:**
- Modify: `src/main/features/narrative/roleplay-system.ts`
- Modify: `src/main/features/narrative/roleplay-progression.ts`
- Modify: `src/main/features/narrative/roleplay-skills.ts`
- Modify: `src/main/features/narrative/roleplay-conditions.ts`
- Modify: `src/main/features/narrative/starting-profile.ts`
- Modify: `src/main/workflow-runner.js`
- Test: `tests/narrative/apply-everything.test.ts`

**Interfaces:**
- Consumes: `RoleplaySystem.getSettings(workspaceId).autoApplyAll`.
- Produces: immediate valid AI mechanics application under Apply Everything; existing return types and pending rows for the Task 5 drain.

- [ ] **Step 1: Write the failing capability matrix**

```ts
test('Apply Everything overrides Manual policy but not rule capabilities', () => {
  roleplay.saveSettings(WORKSPACE, { autoApplyAll: true, defaultUpdatePolicy: 'manual' });
  const health = roleplay.saveDefinition(WORKSPACE, {
    name: 'Health', key: 'health', color: '#dc2626', minimum: 0, maximum: 100,
    appliesTo: ['Characters'], updatePolicy: 'manual', aiChangesMaximum: true,
  });
  roleplay.setTargetValue(WORKSPACE, health.id, 'entity', 'elias', { current: 100 });
  expect(roleplay.proposeChange({
    id: 'apply-all-resource', workspaceId: WORKSPACE, definitionId: health.id,
    entityId: 'elias', delta: -20, maximumDelta: 5, source: 'ai', provenanceId: 'turn-a',
  }).status).toBe('applied');

  roleplay.saveDefinition(WORKSPACE, { ...health, aiChangesMaximum: false });
  expect(() => roleplay.proposeChange({
    id: 'maximum-forbidden', workspaceId: WORKSPACE, definitionId: health.id,
    entityId: 'elias', delta: 0, maximumDelta: 5, source: 'ai', provenanceId: 'turn-b',
  })).toThrow('cannot change this maximum');
});
```

Add equivalent cases for progression off/`aiOnlyAdds`/`aiRaises`/`aiLowers`, skills disabled/`aiAssigns`/`aiRaises`/`aiLowers`/`aiCreates`, conditions disabled/`aiCreates`, and Manual-default inventory/scene changes. Include a manual/time/level/threshold source control that retains its existing behavior.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/narrative/apply-everything.test.ts`
Expected: FAIL on Manual-only resource, progression, skill, condition, inventory, and scene gates.

- [ ] **Step 3: Bypass only policy gates**

In each resolver, read `const applyAll = this.getSettings(input.workspaceId).autoApplyAll === true` (or the existing roleplay instance's settings). Change Manual checks to `storedPolicy === 'manual' && !applyAll`. Change pending-status expressions to require `!applyAll`; valid Apply Everything AI rows therefore apply immediately, including resource maximum changes when `aiChangesMaximum` is true. Keep all existing `off`, membership, direction, creation, and maximum checks before the status write.

In `starting-profile.ts`, read the Roleplay settings and use `settings.config.policy !== 'manual' || roleplaySettings.autoApplyAll` for the progression and skill inclusion conditions. Keep `mode === 'levels'`, `enabled`, catalog, and rank validation unchanged.

In `workflow-runner.js`, update the prefilters to use the whole settings object:

```js
function shouldProcessNarrativeEntityProposal(proposal, settings) {
  return Boolean(proposal) && (settings.autoApplyAll || settings.defaultUpdatePolicy !== 'manual');
}

function shouldProcessNarrativeIdentityUpdate(update, settings) {
  if (!settings.autoApplyAll && settings.defaultUpdatePolicy === 'manual') return false;
  if (settings.defaultUpdatePolicy === 'review' && !settings.autoApplyAll) return true;
  return settings.autoApplyAll
    || (update?.identityEstablished === true && Number(update.confidence) >= 0.9);
}
```

Pass `roleplaySettings` at the existing call sites. Make `entityCreationFor` return the stored creation policy unchanged when `autoApplyAll` is true; otherwise retain its current Review conversion. Include enabled Manual resources in the definitions filter when the flag is on. Pass `roleplaySettings.autoApplyAll` into `describeNewCharacterProfile`, `loadNarrativeSkillsContext`, and `loadNarrativeProgressionContext`; their Manual checks become `storedPolicy === 'manual' && !autoApplyAll`, while `off`/`enabled` checks remain.

Move the `roleplaySettings` read before the definitions filter so the filter can use it. Pass `autoApplyAll: roleplaySettings.autoApplyAll` in the `resolveOrPropose` context and as the fourth argument to `resolveIdentityUpdate`; otherwise Task 4's entity branch will never receive the mode from the workflow.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `npm test -- tests/narrative/apply-everything.test.ts tests/narrative/roleplay-system.test.ts tests/narrative/roleplay-progression.test.ts tests/narrative/roleplay-skills.test.ts tests/narrative/roleplay-mechanics.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/features/narrative/roleplay-system.ts src/main/features/narrative/roleplay-progression.ts src/main/features/narrative/roleplay-skills.ts src/main/features/narrative/roleplay-conditions.ts src/main/features/narrative/starting-profile.ts src/main/workflow-runner.js tests/narrative/apply-everything.test.ts
git commit -m "apply mechanics under Apply Everything"
```

## Task 4: Resolve entities and merges for Apply Everything

**Files:**
- Modify: `src/main/features/narrative/narrative-entities.ts`
- Test: `tests/narrative/apply-everything.test.ts`

**Interfaces:**
- Consumes: `NarrativeEntityContext.autoApplyAll?: boolean` and the stored entity-creation policy.
- Produces: `NarrativeEntitySystem.applyEverythingChange(workspaceId, changeId, mergeEntity)` returning `{ change, merge? }`, where `merge` is `{sourceId,targetId}` when a merge occurred. Add a private `exactMatches(workspaceId, proposal, confirmedOnly)` helper returning all matching `EntityRow` records; `confirmedOnly: true` excludes every `status = 'proposed'` row.

- [ ] **Step 1: Write the failing entity branch tests**

```ts
test('merges a provisional duplicate onto the unique known match', () => {
  const payload = JSON.stringify({
    referenceId: 'new:selka', name: 'Selka Venn', type: 'Characters', decision: 'new',
    identityEstablished: true, confidence: 0.5, description: 'A known person.', excerpt: 'Selka.',
  });
  const addProvisional = (changeId, entityId, provenanceId) => {
    db.prepare(`INSERT INTO entities
      (id, workspaceId, type, canonicalName, aliases, lore, loreDocumentId, data, status, createdAt, last_modified)
      VALUES (?, ?, 'Characters', 'Selka Venn', '[]', '', NULL, '{}', 'proposed', 1, 1)`)
      .run(entityId, WORKSPACE);
    db.prepare(`INSERT INTO roleplay_entity_changes
      (workspace_id, change_id, entity_id, created_entity, payload_json, status, provenance_id, created_at, resolved_at)
      VALUES (?, ?, ?, 1, ?, 'pending', ?, 1, NULL)`)
      .run(WORKSPACE, changeId, entityId, payload, provenanceId);
  };
  addProvisional('change-one', 'provisional-one', 'turn-one');
  addProvisional('change-two', 'provisional-two', 'turn-two');
  insertEntity({ id: 'known', canonicalName: 'Selka Venn', status: 'confirmed' });
  const merge = (sourceId, targetId) => {
    expect(targetId).toBe('known');
    db.prepare('DELETE FROM entities WHERE id = ?').run(sourceId);
  };
  const firstResult = system.applyEverythingChange(WORKSPACE, 'change-one', merge);
  const secondResult = system.applyEverythingChange(WORKSPACE, 'change-two', merge);
  expect(firstResult.merge).toEqual({ sourceId: 'provisional-one', targetId: 'known' });
  expect(secondResult.merge).toEqual({ sourceId: 'provisional-two', targetId: 'known' });
  expect(secondResult.change).toMatchObject({ status: 'applied', entityId: 'known' });
  expect(countEntities()).toBe(1);
});
```

Add tests for zero/multiple possible matches, sparse `identityEstablished: false`, new/off/Review/Automatic modes, both classification-doubt branches, missing spot/place containers, identity-update merges, and missing source/target rows. Use the existing `entityProposal` and database helpers from `narrative-entities.test.ts`.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/narrative/apply-everything.test.ts`
Expected: FAIL because `applyEverythingChange` is not defined and the entity context has no flag.

- [ ] **Step 3: Implement the entity branch**

Add `autoApplyAll?: boolean` to `NarrativeEntityContext`; pass it through `resolveOrPropose` and as an optional fourth argument to `resolveIdentityUpdate`. Extract the existing creation-mode calculation into a private helper shared by proposal and drain paths. In `resolveOrPropose`, allow Review/Automatic modes and ignore confidence/classification-review gates only when the context flag is true; retain `off`, `identityEstablished`, decision, match, and container checks.

Implement `applyEverythingChange` using the existing private helpers (`getChange`, `provisionalEntity`, `findExactMatch`/`mayAlreadyExist`, `findRevivable`, `classified`, `otherReading`, `applyIdentityUpdate`, and `resolveChange`). Gather all exact/possible matches rather than accepting the first ambiguous candidate. If a provisional source has a unique known target, call the injected `mergeEntity(sourceId,targetId)` and record the merge before refreshing the change. Reject invalid branches through the existing rejection path so provisional rows are removed safely.

For a provisional source, call `exactMatches(workspaceId, proposal, true)` first and exclude provisional entities from that target set. Only if no confirmed match exists, fall back to `exactMatches(workspaceId, proposal, false)` for the active-story match set. This is required for the two-provisional fixture above: the confirmed `known` row is the unique target, not an ambiguity with the other provisional row.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `npm test -- tests/narrative/apply-everything.test.ts tests/narrative/narrative-entities.test.ts`
Expected: PASS, including the existing manual approval tests.

- [ ] **Step 5: Commit**

```bash
git add src/main/features/narrative/narrative-entities.ts tests/narrative/apply-everything.test.ts
git commit -m "resolve Apply Everything entity changes"
```

## Task 5: Build the scoped drain and activation hook

**Files:**
- Create: `src/main/features/narrative/apply-everything.ts`
- Modify: `src/main/features/narrative/narrative-state.ts`
- Modify: `src/main/ipc-handlers.js`
- Test: `tests/narrative/apply-everything.test.ts`

**Interfaces:**
- Consumes: Task 1 settings, Task 2 narrative resolver, Task 3 mechanics resolvers, Task 4 entity resolver, and the injected entity store.
- Produces: `drainApplyEverything` and `ApplyEverythingReport` exactly as declared in the Feature Contract.

- [ ] **Step 1: Write the failing drain tests**

```ts
test('drains active AI backlog once and skips inactive or non-AI rows', () => {
  const first = drainApplyEverything(db, WORKSPACE, { entitiesStore, backlog: true });
  const second = drainApplyEverything(db, WORKSPACE, { entitiesStore, backlog: true });
  expect(first.applied + first.rejected).toBeGreaterThan(0);
  expect(second.applied).toBe(0);
  expect(second.rejected).toBe(0);
  expect(statusOf('superseded-resource')).toBe('pending');
  expect(statusOf('manual-resource')).toBe('pending');
  expect(statusOf('time-resource')).toBe('applied');
});
```

Add exact-id, prefix-id, mutually-exclusive-scope, phase-order, refreshed-status, merge-report, and enrichment-count assertions. Seed active, superseded, and deleted origins and user-provenance narrative events.

Add a restart-recovery assertion: with the flag already true, calling `get-roleplay-configuration` drains the backlog once; a second call performs no new transitions.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/narrative/apply-everything.test.ts`
Expected: FAIL because `drainApplyEverything` is not defined.

- [ ] **Step 3: Implement scoped phase runners**

Validate that exactly one of `backlog`, `provenanceId`, or `provenancePrefix` is active; `enrichmentOnly` may only be combined with `backlog`. Build table filters with `workspace_id`, pending status, `source = 'ai'` where applicable, and the selected provenance predicate. Use `=` for `provenanceId`; for `provenancePrefix`, escape the backslash character, `%`, and `_` in the prefix and use `LIKE ? ESCAPE '\'`. For narrative events join `narrative_event_evidence` at `ordinal = 0` and require `COALESCE(provenance_interpreter, 'model') = 'model'`; for other tables use `provenance_id` and the active-origin helper.

Run phases in this order: `drainEntities`, `drainNarrative`, `drainResources`, `drainProgression`, `drainSkills`, `drainConditions`, `drainInventory`, `drainScene`. Each phase re-queries pending rows after the previous phase. Resolve approval inside a per-item transaction; on a validation/resolution error, reject that item and continue. After every phase, rebuild `changes` from the current list/get methods. Drain enrichment backlog before `drainEntities` so `mergeEntity` cannot strip `_enrichPending` before it is accepted.

Append every `applyEverythingChange` result's `merge` to `report.merges`, and use its refreshed `change.entityId` when updating the report and workflow handoff maps.

Capture enrichment candidate ids before calling `bulkAcceptEnrichUpdates`, then read the sheets afterward and put only ids whose `_enrichPending` was cleared into `acceptedIds`. Aggregate counts across repeated drains without duplicating ids; locked and still-pending sheets remain in `skipped`.

Expose a public `NarrativeStateSystem.getEvent(workspaceId, eventId)` wrapper around the ledger for refreshed narrative statuses. Use `entitiesStore.mergeEntity` and `entitiesStore.bulkAcceptEnrichUpdates`; do not require source `entities.js` from the compiled drain module.

- [ ] **Step 4: Wire false-to-true activation**

In the `save-roleplay-settings` IPC handler, destructure the incoming payload as `{ workspaceId, settings: input }`, read the previous settings, save the new settings, and invoke the drain only on `!before.autoApplyAll && saved.autoApplyAll`:

```js
const before = roleplay.getSettings(workspaceId);
const saved = roleplay.saveSettings(workspaceId, input);
const report = !before.autoApplyAll && saved.autoApplyAll
  ? drainApplyEverything(db, workspaceId, { entitiesStore, backlog: true })
  : undefined;
return { success: true, settings: saved, applyEverything: report };
```

Require the compiled drain with the same `../../dist-main/main/features/narrative/apply-everything` pattern used by the other narrative modules. No new preload channel is needed.

Also invoke the same idempotent backlog drain from `get-roleplay-configuration` when the persisted flag is already true. This recovers pending rows left by an app restart without requiring another false-to-true transition; the flag-off path remains a no-op.

- [ ] **Step 5: Run the tests and verify they pass**

Run: `npm test -- tests/narrative/apply-everything.test.ts`
Expected: PASS, including idempotency and lifecycle assertions.

- [ ] **Step 6: Commit**

```bash
git add src/main/features/narrative/apply-everything.ts src/main/features/narrative/narrative-state.ts src/main/ipc-handlers.js tests/narrative/apply-everything.test.ts
git commit -m "drain Apply Everything backlog"
```

## Task 6: Drain at workflow boundaries and redirect handoff references

**Files:**
- Modify: `src/main/workflow-runner.js`
- Test: `tests/narrative/apply-everything-workflow.test.ts`

**Interfaces:**
- Consumes: `drainApplyEverything` from Task 5 and the report's `changes`, `merges`, and `enrichment.acceptedIds`.
- Produces: current-turn drains at every proposal-producing boundary and redirected local entity maps.

- [ ] **Step 1: Write the failing workflow harness test**

```ts
test('drains current-turn proposals before filling new sheets', async () => {
  const calls: string[] = [];
  const drain = () => {
    calls.push('drain');
    return emptyReport();
  };
  const fill = () => {
    calls.push('fill');
    return {};
  };
  await updateRoleplayStateWithSystemAi({
    workspaceId: WORKSPACE, provenanceId: 'turn-one',
    userMessage: 'Elias enters.', narrativeResponse: '{}',
    drain, fill,
  });
  expect(calls.indexOf('drain')).toBeGreaterThanOrEqual(0);
  expect(calls.indexOf('drain')).toBeLessThan(calls.indexOf('fill'));
});
```

Use `openFullSchemaDatabase`, the existing SQLite binding helper, and `vi.mock` for the AI role resolver and narrative JSON service. Export `updateRoleplayStateWithSystemAi` from `workflow-runner.js` for this internal integration harness; do not expose it through preload. Add optional `drain` and `fill` properties to its internal options object, defaulting to the production drain and `fillNewEntitySheets`, so the harness can observe their order without changing production behavior.

- [ ] **Step 2: Run the workflow test and verify it fails**

Run: `npm test -- tests/narrative/apply-everything-workflow.test.ts`
Expected: FAIL because the drain is not called at the state-transaction boundary and the function is not exported.

- [ ] **Step 3: Insert drains and pass the flag through event creation**

Add a local `drainCurrentTurn(workspaceId, provenanceId, drain = defaultDrain)` wrapper around the injected production `drain` (defaulting to `drainApplyEverything(db, workspaceId, { entitiesStore, provenanceId })`), and use the injected `fill` at the existing `fillNewEntitySheets` call. Call the wrapper with the current options' `drain`:

1. Immediately after the state proposal transaction and before `fillNewEntitySheets`, `finalScene`, and story handoff.
2. After the story event transaction and before maintenance reads.
3. After maintenance/growth proposals and before the normal return.
4. On the maintenance-only early return and in `closeRoleplayScene`, including its already-closed path.

Pass `autoApplyAll: roleplaySettings.autoApplyAll` to every `narrativeState.createEvent` call, including the maintenance and `entity-update:` call at the Worldbuild enrichment site. Read current Roleplay settings at that site rather than assuming the state-pass snapshot.

The wrapper must return the empty report immediately when `autoApplyAll` is false; the drain itself also enforces this guard so no caller can accidentally approve Review/Manual backlog rows.

- [ ] **Step 4: Redirect merged handoff ids**

Add a helper that applies every report merge to `narrativeIntroductions`, `referenceIds`, `allowedEntityIds`, and `actorIds`. Replace source ids with target ids, deduplicate sets and introductions, and mark a merged provisional introduction `created: false` so `fillNewEntitySheets` cannot fill it again. Refresh each returned `changes` entry from `report.changes` by `kind` and `id`, preserving any diagnostics fields.

- [ ] **Step 5: Run the workflow tests and verify they pass**

Run: `npm test -- tests/narrative/apply-everything-workflow.test.ts`
Expected: PASS for state, story, maintenance, close, prefix, and merged-introduction cases.

- [ ] **Step 6: Commit**

```bash
git add src/main/workflow-runner.js tests/narrative/apply-everything-workflow.test.ts
git commit -m "drain Apply Everything during workflows"
```

## Task 7: Apply enrichment proposals and drain final leftovers

**Files:**
- Modify: `src/main/workflow-runner.js`
- Test: `tests/narrative/apply-everything.test.ts`
- Test: `tests/narrative/apply-everything-workflow.test.ts`

**Interfaces:**
- Consumes: `entitiesStore.bulkAcceptEnrichUpdates`, `withUpdateOrigin`, and the Task 5 drain report.
- Produces: Review/Open enrichment application under Apply Everything and accurate `updated`/`staged` counts.

- [ ] **Step 1: Write the failing enrichment tests**

```ts
test('applies Review sheets but never Locked sheets', () => {
  const review = entity({ id: 'review', data: { aiPolicy: 'review', _enrichPending: pending } });
  const locked = entity({ id: 'locked', data: { aiPolicy: 'locked', _enrichPending: pending } });
  const report = drainApplyEverything(db, WORKSPACE, { entitiesStore, backlog: true, enrichmentOnly: true });
  expect(report.enrichment.acceptedIds).toEqual(['review']);
  expect(getEntity('review').data._enrichPending).toBeUndefined();
  expect(getEntity('locked').data._enrichPending).toEqual(pending);
});
```

Cover canonical fields, custom fields, links, lore, legacy chapters, Open sheets, invalid/missing references, and a second idempotent drain.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/narrative/apply-everything.test.ts tests/narrative/apply-everything-workflow.test.ts`
Expected: FAIL because Review sheets still stage and finalization does not drain.

- [ ] **Step 3: Honor the mode in both staging branches**

In `stageSheetProposals`, treat `policy === 'open' || autoApplyAll` as immediate application. Delete `_enrichPending` from `nextData`, apply the validated fields/custom fields and proposed links inside `withUpdateOrigin`, and return `applied`. Use the same immediate-application helper for lore and legacy chapter proposals wherever those staged forms are present. If the fresh sheet is locked, return without writing or clearing its staged data.

In the main `enrichEntities` branch, use the same `policy === 'open' || autoApplyAll` condition. Apply `proposedData`, `incomingLore`, and `proposedLinks`, delete `_enrichPending`, add the sheet to `updatedIds`, and keep the existing origin/evidence recording. Locked sheets remain excluded by the target filter and by the branch guard.

- [ ] **Step 4: Drain finalization leftovers**

Before the `enrichEntities` return, call `drainApplyEverything` with `provenancePrefix: 'entity-update:'`, then call it with `backlog: true, enrichmentOnly: true`. For every `report.enrichment.acceptedIds` that is already in `stagedIds`, delete it from `stagedIds` and add it to `updatedIds`; backlog ids outside this run must not inflate the current run's counts. Compute `updated` and `staged` after those updates. Do not drain user-provenance narrative events or locked sheets.

- [ ] **Step 5: Run the tests and verify they pass**

Run: `npm test -- tests/narrative/apply-everything.test.ts tests/narrative/apply-everything-workflow.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/main/workflow-runner.js tests/narrative/apply-everything.test.ts tests/narrative/apply-everything-workflow.test.ts
git commit -m "apply Everything enrichment"
```

## Task 8: Expose the fourth renderer-only policy mode

**Files:**
- Create: `src/renderer/features/configuration/roleplay/policy-mode.js`
- Modify: `src/renderer/components/RoleplayModeSection.jsx`
- Modify: `src/renderer/features/configuration/roleplay/NarrativeStateSection.jsx`
- Modify: `src/renderer/features/configuration/roleplay/RulesParts.jsx`
- Modify: `src/renderer/features/configuration/roleplay/ProgressionSection.jsx`
- Modify: `src/renderer/features/configuration/roleplay/ResourceModal.jsx`
- Modify: `src/renderer/features/configuration/roleplay/ResourcesSection.jsx`
- Modify: `src/renderer/features/configuration/roleplay/SkillsSection.jsx`
- Modify: `src/renderer/features/configuration/roleplay/ConditionsSection.jsx`
- Modify: `src/renderer/features/configuration/roleplay/EntityCreationDialog.jsx`
- Modify: `src/renderer/features/worldbuild/WorldbuildRules.jsx`
- Test: `tests/renderer/policy-mode.test.ts`

**Interfaces:**
- Consumes: `config.settings.autoApplyAll` and each section's stored policy.
- Produces: `effectivePolicy(storedPolicy, autoApplyAll)` and `policySelection(storedPolicy, autoApplyAll, selected)` returning `{autoApplyAll, storedPolicy}`; the fourth value is `apply-everything`.

- [ ] **Step 1: Write the failing renderer policy tests**

```ts
import { effectivePolicy, policySelection, POLICY_OPTIONS } from '../../src/renderer/features/configuration/roleplay/policy-mode';

test('shows the fourth mode without overwriting the stored policy', () => {
  expect(effectivePolicy('manual', true)).toBe('apply-everything');
  expect(policySelection('manual', false, 'apply-everything'))
    .toEqual({ autoApplyAll: true, storedPolicy: 'manual' });
  expect(policySelection('manual', true, 'review'))
    .toEqual({ autoApplyAll: false, storedPolicy: 'review' });
  expect(POLICY_OPTIONS.map(option => option.value))
    .toEqual(['manual', 'review', 'automatic', 'apply-everything']);
});
```

Add a condition-list assertion using `conditionChangeItems(config)` and verify the resolver map contains `condition: 'resolveRoleplayConditionChange'`.

- [ ] **Step 2: Run the renderer test and verify it fails**

Run: `npm test -- tests/renderer/policy-mode.test.ts`
Expected: FAIL because the helper and fourth option do not exist.

- [ ] **Step 3: Implement the pure policy helper**

```js
export const APPLY_EVERYTHING = 'apply-everything';
export const effectivePolicy = (storedPolicy, autoApplyAll) =>
  autoApplyAll ? APPLY_EVERYTHING : storedPolicy;
export function policySelection(storedPolicy, autoApplyAll, selected) {
  return selected === APPLY_EVERYTHING
    ? { autoApplyAll: true, storedPolicy }
    : { autoApplyAll: false, storedPolicy: selected };
}
```

Add `apply-everything` to `POLICY_OPTIONS` and `POLICY_LABEL` in the helper, preserving the existing `mixed` label for mixed resource displays, with help text explaining that valid changes apply automatically while capability limits remain. Import and re-export those constants from `RulesParts.jsx` so existing `ResourceModal` imports keep one source of truth.

- [ ] **Step 4: Thread the mode through Narrative State and shared rule menus**

Add `autoApplyAll: false` to `EMPTY_SETTINGS`. In `RoleplayModeSection`, pass `policy={effectivePolicy(settings.defaultUpdatePolicy, settings.autoApplyAll)}`; selecting Apply Everything calls `saveSettings({autoApplyAll: true})`, while selecting a stored policy calls `saveSettings({autoApplyAll: false, defaultUpdatePolicy: policy})`. After a successful save, `await load()` before announcing so pending counts and rule statuses refresh. In `NarrativeStateSection`, add the fourth entry to its local `POLICIES` array as well as the shared options, and add an Apply Everything help branch instead of letting it fall through to the Automatic description.

In `WorldbuildRules`, derive `autoApplyAll` from `config.settings` and pass it plus an `onAutoApplyAll` callback to Resources, Progression, Skills, and Conditions. The callback saves only `autoApplyAll` through `saveRoleplaySettings`, then awaits `changed()` to reload configuration and announce the drain; it never rewrites a rule policy. Each section's regular policy callback first exits the flag, then saves its existing stored policy. Apply Everything callbacks only set the flag.

In `RulesParts`, accept `autoApplyAll` and `onAutoApplyAll` in `AiLane` and `AiPolicyPart`; display the effective policy and route the fourth option to `onAutoApplyAll(true)`. Treat Manual as inactive only when the flag is off so capability tokens remain visible under Apply Everything.

In `ResourcesSection`, the lane-level Apply Everything choice must not loop over or rewrite resource definitions. Regular choices still call `setAllPolicies`, but first exit the flag. Pass `autoApplyAll` and the callback into every per-resource control and `ResourceModal`; use `effectivePolicy(common, autoApplyAll)` for the lane and `effectivePolicy(definition.updatePolicy, autoApplyAll)` for each resource control. Make `anyActive` true when Apply Everything is on so the value permission is not hidden merely because every stored policy is Manual. Pass the flag into `ResourceTile` too: compare the stored policy with `common` to decide whether an exception exists, but display `effectivePolicy(policy, autoApplyAll)` in its label and exception token. In `ResourceModal`, keep `draft.updatePolicy` as the stored three-mode value; display `effectivePolicy(draft.updatePolicy, autoApplyAll)` in the menu label and help, use that effective mode for the Manual help branch, and use it for each menu item's `checked` state. The fourth choice calls the parent flag callback without changing the draft. Regular choices call the parent exit callback and update the draft. Separate `storedManual` from `aiManual = storedManual && !autoApplyAll` for the maximum-permission UI and submit normalization, so Apply Everything does not accidentally force `aiChangesMaximum` off. The checkbox remains governed by `aiChangesMaximum`, never by Apply Everything.

In `ProgressionSection`, `SkillsSection`, and `ConditionsSection`, use the same selection helper for both `AiLane` and `AiPolicyPart`, and pass `effectivePolicy(storedPolicy, autoApplyAll)` as their displayed `policy`/`value`. Remove or replace `ProgressionSection`'s local three-item `POLICY_OPTIONS` with the shared helper options so `PolicyBlock` also offers the fourth mode. Preserve their existing config save functions for Manual/Review/Automatic and call `onAutoApplyAll` only for the flag transition.

In `EntityCreationDialog`, keep the three creation modes. When `updatePolicy === 'apply-everything'`, explain that Review and Automatic creation modes are treated alike and Off remains Off; do not add a fourth creation value.

- [ ] **Step 5: Add condition changes to Narrative State**

Import `conditionChangeItems` from `../features/roleplay/changeKinds` and add `...conditionChangeItems(config)` to the `all` list in `RoleplayModeSection`. Add `condition: 'resolveRoleplayConditionChange'` to `RESOLVERS`. The existing `NarrativeStateSection` already has condition display support; its approve/reject and bulk actions will now call the real resolver. Keep the existing `await load(); announce()` sequence after every resolve.

- [ ] **Step 6: Run renderer and related tests**

Run: `npm test -- tests/renderer/policy-mode.test.ts tests/change-kinds.test.ts`
Expected: PASS. Run `npm run typecheck` and `npm run build` to catch prop and JSX integration errors.

- [ ] **Step 7: Commit**

```bash
git add src/renderer tests/renderer/policy-mode.test.ts
git commit -m "add Apply Everything policy mode"
```

## Task 9: Verify the complete feature and self-review

**Files:**
- Test: all files listed in the File Map

- [ ] **Step 1: Run focused tests**

Run: `npm test -- tests/narrative/apply-everything.test.ts tests/narrative/apply-everything-workflow.test.ts tests/renderer/policy-mode.test.ts tests/database/new-story.test.ts`
Expected: PASS.

- [ ] **Step 2: Run runtime, type, and production checks**

Run: `npm run build:narrative && npm run typecheck && npm run build`
Expected: PASS with no TypeScript, JSX, migration, or bundled-module errors.

- [ ] **Step 3: Run the full suite**

Run: `npm test`
Expected: PASS across the existing narrative, database, Worldbuild, and renderer-adjacent suites. Investigate any regression rather than weakening an existing assertion.

- [ ] **Step 4: Perform the spec self-review**

Check every Feature Contract row against a task and test: stored-policy preservation, model/user provenance, all narrative review gates, every mechanics capability switch, entity match/merge/reject branches, inactive origins, enrichment locked sheets, workflow timing, condition resolution, and new-story copying. Check that every interface name and report field is identical across Tasks 1–8. Confirm that no source implementation was changed before plan approval and that no hidden/headless Molfar Vertep process was started.

- [ ] **Step 5: Commit the verified plan implementation**

```bash
git add src tests docs/superpowers/plans/2026-12-23-apply-everything-mode.md
git commit -m "implement Apply Everything mode"
```
