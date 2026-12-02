import { describe, expect, test } from 'vitest';

const { DEFAULT_CALENDAR, extractClockTarget } = require('../../src/main/features/worldbuild/calendar-service.js');

const clock = (hour: number, minute = 0) => ({ eraId: 'ce', year: 997, month: 5, day: 15, hour, minute });
const time = (text: string, futureOnly = false, start = clock(0)) => {
  const target = extractClockTarget(text, start, DEFAULT_CALENDAR, futureOnly);
  return target ? `${target.hour}:${String(target.minute).padStart(2, '0')}` : null;
};

describe('explicit clock in the text', () => {
  test('ignores a count that only looks like a time', () => {
    expect(time('The veteran plants the staff and rests both hands at two points on top.')).toBeNull();
    expect(time('He broke the 3 training staffs.')).toBeNull();
    expect(time('He looked at 2 doors.')).toBeNull();
  });

  test('reads a time of day once something marks it as one', () => {
    expect(time('They arrived at three o’clock.')).toBe('3:00');
    expect(time('They left at 16:00.')).toBe('16:00');
    expect(time('At 14:30 the bell rang.')).toBe('14:30');
    expect(time('At half past two he came back.')).toBe('2:30');
    expect(time('At quarter to six the gates closed.')).toBe('5:45');
    expect(time('The clock struck five.')).toBe('5:00');
    expect(time('They met at 9 pm.')).toBe('21:00');
  });

  test('places the afternoon and the night after noon', () => {
    expect(time('They set out at two in the afternoon.')).toBe('14:00');
    expect(time('They came back at 9 at night.')).toBe('21:00');
    expect(time('She woke at four in the morning.')).toBe('4:00');
  });

  test('reads noon', () => {
    expect(time('At noon the square filled up.')).toBe('12:00');
  });

  test('treats a time already behind the clock as a recollection', () => {
    const text = 'He was wandering the hill at half past six in the morning. They came back at 15:00.';
    expect(time(text, false, clock(14, 5))).toBe('15:00');
    expect(time('He was wandering the hill at half past six in the morning.', false, clock(14, 5))).toBeNull();
  });

  test('takes only a deadline from the player', () => {
    expect(time('I will wait until 18:00.', true)).toBe('18:00');
    expect(time('I will arrive at 18:00.', true)).toBeNull();
  });
});

describe('noon needs a marker', () => {
  test('a plan that names noon is not the time now', () => {
    expect(time('Waiting on hand wraps before the noon bell.', false, clock(10, 3))).toBeNull();
    expect(time('The bells rang. It was noon.', false, clock(10, 3))).toBe('12:00');
    expect(time('Noon struck over the square.', false, clock(10, 3))).toBe('12:00');
  });
});

describe('the turn time advance', () => {
  const { resolveTurnTimeAdvance } = require('../../src/main/features/worldbuild/calendar-service.js');
  const at = (hour: number, minute: number) => ({ eraId: 'ce', year: 997, month: 5, day: 15, hour, minute });
  const model = (target: any, extra: Record<string, unknown> = {}) => ({
    actionType: 'dialogue', basis: target ? 'explicit' : 'matrix',
    duration: { years: 0, months: 0, days: 0, hours: 0, minutes: target ? 0 : 5 }, targetPosition: target, confidence: 0.5, evidence: '', ...extra
  });
  const resolve = (timeAdvance: any, start: any, narrativeResponse = '') =>
    resolveTurnTimeAdvance(DEFAULT_CALENDAR, start, { timeAdvance, userMessage: '', narrativeResponse });

  test('a time with no am or pm is the next one on a twelve-hour clock', () => {
    const advance = resolve(model(at(12, 44), { targetKind: 'now', dayPart: null }), at(0, 34), '"Twelve-forty-four," she says.');
    expect(advance.targetPosition).toMatchObject({ hour: 0, minute: 44 });
  });

  test('a fold never moves a time the model placed in the afternoon', () => {
    const advance = resolve(model(at(15, 0), { targetKind: 'now', dayPart: 'pm' }), at(2, 0), 'They arrive at three in the afternoon.');
    expect(advance.targetPosition).toMatchObject({ hour: 15 });
  });

  test('the same holds when the narrative is in another language and the parser reads nothing', () => {
    const advance = resolve(model(at(12, 44), { targetKind: 'now', dayPart: null }), at(0, 34), '"Meia-noite e quarenta e quatro", diz ela.');
    expect(advance.targetPosition).toMatchObject({ hour: 0, minute: 44 });
  });

  test('a planned time never moves the clock, and the parser does not override the estimate', () => {
    const planned = resolve(model(at(12, 0), { targetKind: 'planned', dayPart: 'pm' }), at(10, 3), 'We meet at noon.');
    expect(planned.targetPosition).toBeNull();
    expect(planned.basis).toBe('matrix');
    const estimated = resolve(model(null, { targetKind: 'now', dayPart: null }), at(10, 3), 'They left at 16:00.');
    expect(estimated.targetPosition).toBeNull();
    expect(estimated.clockCheck).toEqual({ hour: 16, minute: 0 });
  });

  test('without the model, the parser still reads the time', () => {
    const advance = resolve(null, at(14, 0), 'They came back at 15:00.');
    expect(advance).toMatchObject({ basis: 'explicit', targetKind: 'now', dayPart: 'pm', targetPosition: { hour: 15, minute: 0 } });
  });
});
