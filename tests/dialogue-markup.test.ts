import { describe, expect, test } from 'vitest';
import { markDialogue, parseMarkdown, parseMarkdownCached } from '../src/renderer/utils/markdown';

const span = (mark: string, html: string) => `<span class="dialogue" data-mark="${mark}">${html}</span>`;

describe('colored dialogue markup', () => {
  test('marks closed quotes, straight and curly', () => {
    expect(markDialogue('She said &quot;close the door&quot; and left.'))
      .toBe(`She said ${span('quotes', '&quot;close the door&quot;')} and left.`);
    expect(markDialogue('He whispered “not yet”.')).toBe(`He whispered ${span('quotes', '“not yet”')}.`);
    expect(markDialogue('«Bonsoir», dit-il.')).toBe(`${span('guillemets', '«Bonsoir»')}, dit-il.`);
  });

  test('leaves quotes that never close', () => {
    expect(markDialogue('She said &quot;close the door and left.')).toBe('She said &quot;close the door and left.');
    expect(markDialogue('He whispered “not yet.')).toBe('He whispered “not yet.');
  });

  test('a line that opens with a dash is speech until the line ends', () => {
    expect(markDialogue('— Close the door.')).toBe(`— ${span('dash', 'Close the door.')}`);
  });

  test('spaced dashes switch between speech and narration', () => {
    expect(markDialogue('— Close it — he said. — Now.'))
      .toBe(`— ${span('dash', 'Close it')} — he said. — ${span('dash', 'Now.')}`);
  });

  test('a mid-line dash needs a closing dash', () => {
    expect(markDialogue('he hesitated — and left')).toBe('he hesitated — and left');
    expect(markDialogue('She said — come here — and smiled.')).toBe(`She said —${span('dash', ' come here ')}— and smiled.`);
  });

  test('quotes inside dash speech are marked inside it, never across it', () => {
    expect(markDialogue('— He said “no” yesterday.'))
      .toBe(`— ${span('dash', `He said ${span('quotes', '“no”')} yesterday.`)}`);
  });

  test('the parser leaves code, links and images alone', () => {
    const html = parseMarkdown('Run `say "hi"` now.\n\n```js\nconst a = "x";\n```\n\n![a "b"](pic.png)', false, { dialogue: true });
    expect(html).not.toContain('class="dialogue"');
  });

  test('only marks when asked, and keeps the two results apart in the cache', () => {
    expect(parseMarkdown('“Hi.”')).not.toContain('dialogue');
    expect(parseMarkdown('“Hi.”', false, { dialogue: true })).toContain(span('quotes', '“Hi.”'));
    expect(parseMarkdownCached('“Cached.”')).not.toContain('dialogue');
    expect(parseMarkdownCached('“Cached.”', { dialogue: true })).toContain('dialogue');
  });
});

describe('emphasis around dialogue', () => {
  const em = (html: string) => `<em class="italic text-gray-300">${html}</em>`;
  const parse = (text: string) => parseMarkdown(text, false, { dialogue: true });

  test('nested italics stay inside the dialogue span', () => {
    expect(parse('*"It’s *following*..."*'))
      .toContain(em(span('quotes', `&quot;It’s ${em('following')}...&quot;`)));
  });

  test('plain emphasis and bold still render', () => {
    expect(parse('She *really* meant it.')).toContain(`She ${em('really')} meant it.`);
    expect(parse('A **bold** word.')).toContain('<strong class="text-accent font-bold">bold</strong>');
    expect(parse('*"Run."*')).toContain(em(span('quotes', '&quot;Run.&quot;')));
  });

  test('stray or spaced asterisks stay literal', () => {
    expect(parse('5 * 3 * 2')).toContain('5 * 3 * 2');
    expect(parse('a lone *star')).toContain('a lone *star');
  });
});
