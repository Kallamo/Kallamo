import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';
import {
  createGenerationTracker,
  createHistoryEdit,
  isGenerationEventForWorkspace,
  isRetryableGenerationError,
  prepareGenerationSubmission,
  resolveActiveGenerationTarget
} from '../src/renderer/features/chat/generation-target';

const require = createRequire(import.meta.url);
const {
  applyGenerationHistory,
  GenerationTargetError,
  resolveWorkspaceGenerationTarget,
  rewoundMessageIds,
  withoutRewoundSummaries
} = require('../src/main/features/chat/generation-target');

type ChatRow = {
  id: string;
  activeProfiles: string;
  activeWorkflows: string;
};

type TargetRow = {
  id: string;
  steps?: string;
};

function createDatabase({
  chat,
  profiles = [],
  workflows = []
}: {
  chat: ChatRow;
  profiles?: TargetRow[];
  workflows?: TargetRow[];
}) {
  return {
    prepare(query: string) {
      if (query.includes('FROM chats')) {
        return { get: (id: string) => id === chat?.id ? chat : undefined };
      }
      if (query.includes('FROM writing_profiles')) {
        return { get: (id: string) => profiles.find(profile => profile.id === id) };
      }
      if (query.includes('FROM workflows')) {
        return { get: (id: string) => workflows.find(workflow => workflow.id === id) };
      }
      throw new Error(`Unexpected query: ${query}`);
    }
  };
}

describe('main-process generation target validation', () => {
  const chat = {
    id: 'workspace-1',
    activeProfiles: JSON.stringify(['profile-1']),
    activeWorkflows: JSON.stringify(['workflow-1'])
  };
  const profiles = [{ id: 'profile-1' }, { id: 'profile-2' }];
  const workflows = [{ id: 'workflow-1', steps: JSON.stringify([{ profileId: 'profile-2' }]) }];

  test('allows a direct profile active in the workspace', () => {
    const result = resolveWorkspaceGenerationTarget(
      createDatabase({ chat, profiles, workflows }),
      chat.id,
      'profile-1'
    );
    expect(result).toMatchObject({ kind: 'profile', target: profiles[0] });
  });

  test('rejects a direct profile that is not active in the workspace', () => {
    expect(() => resolveWorkspaceGenerationTarget(
      createDatabase({ chat, profiles, workflows }),
      chat.id,
      'profile-2'
    )).toThrowError(expect.objectContaining<Partial<InstanceType<typeof GenerationTargetError>>>({
      code: 'target-not-active'
    }));
  });

  test('allows an active workflow to use an internally configured inactive profile', () => {
    const result = resolveWorkspaceGenerationTarget(
      createDatabase({ chat, profiles, workflows }),
      chat.id,
      'workflow-1'
    );
    expect(result).toMatchObject({ kind: 'workflow', target: workflows[0] });
  });

  test('does not fall back to an arbitrary profile when no target is provided', () => {
    expect(() => resolveWorkspaceGenerationTarget(
      createDatabase({ chat, profiles, workflows }),
      chat.id,
      ''
    )).toThrowError(expect.objectContaining({ code: 'target-required' }));
  });
});

describe('renderer generation target resolution', () => {
  const input = {
    activeProfileIds: ['profile-1'],
    activeWorkflowIds: ['workflow-1'],
    profiles: [{ id: 'profile-1' }, { id: 'profile-2' }],
    workflows: [{ id: 'workflow-1' }]
  };

  test('replaces a stale profile selection with an active target', () => {
    expect(resolveActiveGenerationTarget({
      ...input,
      selectedTargetId: 'profile-2'
    })?.id).toBe('profile-1');
  });

  test('keeps an active workflow target valid', () => {
    expect(resolveActiveGenerationTarget({
      ...input,
      selectedTargetId: 'workflow-1'
    })?.id).toBe('workflow-1');
  });

  test('rejects progress emitted for another workspace', () => {
    expect(isGenerationEventForWorkspace({ chatId: 'workspace-2' }, 'workspace-1')).toBe(false);
    expect(isGenerationEventForWorkspace({}, 'workspace-1')).toBe(false);
    expect(isGenerationEventForWorkspace({ chatId: 'workspace-1' }, 'workspace-1')).toBe(true);
  });
});

describe('a stopped generation', () => {
  test('its late tokens never reach the next reply', () => {
    const generation = createGenerationTracker();
    generation.begin();
    expect(generation.acceptsToken('run-1')).toBe(true);
    generation.stop();
    expect(generation.acceptsToken('run-1')).toBe(false);
    generation.begin();
    expect(generation.acceptsToken('run-2')).toBe(true);
    expect(generation.acceptsToken('run-1')).toBe(false);
  });

  test('a reply that comes back after Stop is no longer the current request', () => {
    const generation = createGenerationTracker();
    const first = generation.begin();
    generation.stop();
    expect(generation.isCurrent(first)).toBe(false);
    const second = generation.begin();
    expect(generation.isCurrent(second)).toBe(true);
    expect(generation.isCurrent(first)).toBe(false);
  });
});

describe('generation submission and temporary history', () => {
  const messages = [
    { id: 'user-1', role: 'user', content: 'Original prompt' },
    { id: 'ai-1', role: 'ai', content: 'Original response' }
  ];

  test('requires a target and preserves pending attachments', () => {
    const files: any[] = [{ name: 'notes.txt' }];
    expect(prepareGenerationSubmission({ inputValue: '', pendingFiles: files, targetId: 'profile-1' })).toEqual({
      content: 'Attached files: notes.txt',
      targetId: 'profile-1',
      attachedFiles: files
    });
    expect(prepareGenerationSubmission({ inputValue: 'Hello', pendingFiles: files, targetId: '' })).toBeNull();
  });

  test('builds the edited-history contract with the actual message id', () => {
    expect(createHistoryEdit('user-1', 'Edited prompt')).toEqual({
      messageId: 'user-1',
      content: 'Edited prompt'
    });
  });

  test('edits or regenerates only the temporary provider history', () => {
    expect(applyGenerationHistory(messages, {
      historyEdit: createHistoryEdit('user-1', 'Edited prompt')
    })).toEqual([{ id: 'user-1', role: 'user', content: 'Edited prompt' }]);
    expect(applyGenerationHistory(messages, { regenerateMessageId: 'ai-1' })).toEqual([
      { id: 'user-1', role: 'user', content: 'Original prompt' }
    ]);
    expect(messages[1].content).toBe('Original response');
  });

  test('an edit takes back the edited message and everything after it, and the summaries of them', () => {
    const story = ['u1', 'a1', 'u2', 'a2', 'u3', 'a3'].map(id => ({ id, role: id.startsWith('u') ? 'user' : 'ai', content: id }));
    expect([...rewoundMessageIds(story, { historyEdit: createHistoryEdit('u2', 'Edited') })]).toEqual(['u2', 'a2', 'u3', 'a3']);
    expect([...rewoundMessageIds(story, { regenerateMessageId: 'a3' })]).toEqual(['a3']);
    expect(rewoundMessageIds(story, {}).size).toBe(0);

    const rewound = rewoundMessageIds(story, { historyEdit: createHistoryEdit('u2', 'Edited') });
    const blocks = [
      { id: 'before', type: 'summarized', messages: ['u1', 'a1'] },
      { id: 'across', type: 'summarized', messages: [{ id: 'a1' }, { id: 'u2' }] },
      { id: 'after', type: 'summarized', messages: ['u3', 'a3'] },
      { id: 'note', type: 'manual', title: 'Note' }
    ];
    expect(withoutRewoundSummaries(JSON.stringify(blocks), rewound).map((block: { id: string }) => block.id)).toEqual(['before', 'note']);
    expect(withoutRewoundSummaries(blocks, new Set())).toHaveLength(4);
  });

  test('exposes retry controls only for resumable provider errors', () => {
    expect(isRetryableGenerationError({ retryable: true })).toBe(true);
    expect(isRetryableGenerationError({ retryable: false })).toBe(false);
    expect(isRetryableGenerationError({})).toBe(false);
  });
});
