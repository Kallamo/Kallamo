import { describe, expect, test } from 'vitest';
import { parseMessageContent } from '../src/renderer/features/chat/message-content';

describe('reasoning shown apart from the reply', () => {
  test('splits a closed block from the reply', () => {
    expect(parseMessageContent('<think>plan</think>Answer')).toEqual({ thinking: 'plan', response: 'Answer' });
  });

  test('reads text before a lone closing tag as reasoning the chat template opened', () => {
    expect(parseMessageContent('plan the scene</think>\n\nAnswer')).toEqual({ thinking: 'plan the scene', response: 'Answer' });
  });

  test('leaves a reply without tags untouched', () => {
    expect(parseMessageContent('Just a reply.')).toEqual({ thinking: '', response: 'Just a reply.' });
  });
});
