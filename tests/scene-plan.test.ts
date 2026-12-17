import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { createScenePlanStreamFilter, extractScenePlan } = require('../src/main/features/chat/scene-plan.js');

const PLAN = 'Warden Bram | knows: Ilse said eight (told by Ilse) | wants: a count | does: asks for names';

describe('extracting the scene plan', () => {
  test('separates the plan from the narration', () => {
    expect(extractScenePlan(`<scene_plan>\n${PLAN}\n</scene_plan>\n\nBram frowns.`)).toEqual({ plan: PLAN, text: 'Bram frowns.' });
  });

  test('keeps reasoning in place and leaves a reply without a plan untouched', () => {
    expect(extractScenePlan(`<think>hm</think><scene_plan>none</scene_plan>\nRain.`)).toEqual({ plan: 'none', text: '<think>hm</think>Rain.' });
    expect(extractScenePlan('Rain falls.')).toEqual({ plan: '', text: 'Rain falls.' });
  });

  test('a plan drafted in the reasoning never shields the one in the reply', () => {
    const draft = `<think>Draft:\n<scene_plan>Rue | knows: draft</scene_plan>\nNow write it.</think>`;
    expect(extractScenePlan(`${draft}<scene_plan>\nRue | sabe: final\n</scene_plan>\n\nA mulher dá de ombros.`))
      .toEqual({ plan: 'Rue | sabe: final', text: `${draft}A mulher dá de ombros.` });
    expect(extractScenePlan(`${draft}A mulher dá de ombros.`)).toEqual({ plan: 'Rue | knows: draft', text: `${draft}A mulher dá de ombros.` });
  });

  test('a second plan in the reply is dropped too', () => {
    expect(extractScenePlan(`<scene_plan>one</scene_plan>Rain.\n<scene_plan>two</scene_plan>\nMore rain.`)).toEqual({ plan: 'one', text: 'Rain.\nMore rain.' });
  });

  test('takes plan lines written without the tag out of the reply and into the plan', () => {
    const line = 'Mary | knows: the key is hers | notices: Rue shaking | wants: calm | does: hands it over';
    expect(extractScenePlan(`Rain falls.\n\n${line}\n\nMary sighs.`)).toEqual({ plan: line, text: 'Rain falls.\n\nMary sighs.' });
    expect(extractScenePlan(`<scene_plan>${PLAN}</scene_plan>\nRain.\n- ${line}\nMore rain.`)).toEqual({ plan: `${PLAN}\n- ${line}`, text: 'Rain.\nMore rain.' });
    expect(extractScenePlan('The sign read Open | Closed | Gone.')).toEqual({ plan: '', text: 'The sign read Open | Closed | Gone.' });
  });

  test('an unclosed plan never leaks into the reply', () => {
    expect(extractScenePlan(`<scene_plan>${PLAN}`)).toEqual({ plan: PLAN, text: '' });
  });
});

describe('filtering the plan out of a stream', () => {
  const run = (deltas: string[]) => {
    const filter = createScenePlanStreamFilter();
    return deltas.map(delta => filter.push(delta)).join('') + filter.flush();
  };

  test('drops a plan split across many deltas', () => {
    expect(run(['<sce', 'ne_plan>', PLAN.slice(0, 20), PLAN.slice(20), '</scene', '_plan>', '\n\n', 'Bram ', 'frowns.'])).toBe('Bram frowns.');
  });

  test('streams narration once a line can no longer be a plan line', () => {
    const filter = createScenePlanStreamFilter();
    expect(filter.push('“Rain,”')).toBe('“Rain,”');
    expect(filter.push(' she says.')).toBe(' she says.');
    expect(filter.push('\nRain')).toBe('\n');
    expect(filter.push(' falls.\n')).toBe('Rain falls.\n');
  });

  test('drops plan lines written without the tag, anywhere in the reply', () => {
    const line = `**Mary** | knows: the key is hers (told by Rue) | notices: Rue shaking | wants: calm | does: hands it over`;
    expect(run(['Rain falls.\n\n', line.slice(0, 30), line.slice(30), '\n', 'Mary sighs.'])).toBe('Rain falls.\n\nMary sighs.');
    expect(run(['- Rue | sabe: tudo | percebe: nada | quer: ir\n', 'Rue sorri.'])).toBe('Rue sorri.');
  });

  test('keeps a line with a bar that is not a plan line', () => {
    expect(run(['The sign read Open | Closed | Gone.\n', 'Bram shrugs.'])).toBe('The sign read Open | Closed | Gone.\nBram shrugs.');
  });

  test('releases text that only looked like the start of a plan', () => {
    expect(run(['<', 'b>Loud</b> rain.'])).toBe('<b>Loud</b> rain.');
    expect(run(['<sc'])).toBe('<sc');
  });

  test('a plan that never closes is held back entirely', () => {
    expect(run(['<scene_plan>', PLAN])).toBe('');
  });
});
