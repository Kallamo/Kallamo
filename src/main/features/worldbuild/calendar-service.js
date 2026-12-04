const { chunkContainsEvidence, normalizeEvidence } = require('../world-index/evidence-match');
const { hiddenFields } = require('../../../../dist-main/shared/spoilers');
const { ageAt, derivedAge } = require('../../../../dist-main/shared/world-age');
const {
  absoluteYearFor, clampDate: clampCalendarDate, daysBeforeYear, daysInMonth, integer, isLeapYear, modulo,
  positiveInteger, toOrdinal
} = require('../../../../dist-main/shared/calendar-ordinal');

const STANDARD_MONTHS = [
  ['January', 31], ['February', 28], ['March', 31], ['April', 30],
  ['May', 31], ['June', 30], ['July', 31], ['August', 31],
  ['September', 30], ['October', 31], ['November', 30], ['December', 31]
];

const DEFAULT_CALENDAR = Object.freeze({
  version: 1,
  name: 'Standard Calendar',
  hoursPerDay: 24,
  minutesPerHour: 60,
  months: STANDARD_MONTHS.map(([name, days], index) => ({ id: `month-${index + 1}`, name, days })),
  weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  epochWeekday: 1,
  leapRule: { type: 'gregorian', month: 2, extraDays: 1 },
  eras: [
    { id: 'bce', name: 'Before Common Era', shortName: 'BCE', direction: 'backward', offset: 0 },
    { id: 'ce', name: 'Common Era', shortName: 'CE', direction: 'forward', offset: 1 }
  ],
  defaultEraId: 'ce',
  // Astronomical dates, so winter runs through a leap day instead of leaving 29 February without a season.
  seasons: [
    { id: 'season-spring', name: 'Spring', color: '#86efac', description: '', start: { month: 3, day: 20 }, end: { month: 6, day: 20 } },
    { id: 'season-summer', name: 'Summer', color: '#fcd34d', description: '', start: { month: 6, day: 21 }, end: { month: 9, day: 22 } },
    { id: 'season-autumn', name: 'Autumn', color: '#fdba74', description: '', start: { month: 9, day: 23 }, end: { month: 12, day: 20 } },
    { id: 'season-winter', name: 'Winter', color: '#93c5fd', description: '', start: { month: 12, day: 21 }, end: { month: 3, day: 19 } }
  ]
});

function buildDefaultTimeMatrix(hoursPerDay = DEFAULT_CALENDAR.hoursPerDay) {
  const minutesPerDay = positiveInteger(hoursPerDay, DEFAULT_CALENDAR.hoursPerDay) * 60;
  return {
    version: 1,
    categories: [
      {
        id: 'micro',
        name: 'Instant',
        minimumMinutes: 1,
        maximumMinutes: 5,
        guidance: 'Dialogue lines, combat rounds, lockpicking, and quick visual scans.'
      },
      {
        id: 'local',
        name: 'Brief',
        minimumMinutes: 5,
        maximumMinutes: 20,
        guidance: 'Patching wounds, careful room inspections, a short search, and a quick meal.'
      },
      {
        id: 'transit',
        name: 'Short',
        minimumMinutes: 20,
        maximumMinutes: 90,
        guidance: 'Pushing through heavy crowds, minor gear repairs, setting camp, and a sit-down meal.'
      },
      {
        id: 'macro',
        name: 'Long',
        minimumMinutes: 90,
        maximumMinutes: 480,
        guidance: 'Blacksmithing, deep study, a long rest, and a day of work. Use explicit narrative duration whenever available.'
      },
      {
        id: 'timeskip',
        name: 'Timeskip',
        minimumMinutes: minutesPerDay,
        maximumMinutes: minutesPerDay * 365,
        guidance: 'Downtime, long recovery, waiting, and other transitions spanning days, months, or years. A skip longer than a week has to be stated in the narrative or by the player.'
      }
    ],
    travel: defaultTravel(minutesPerDay)
  };
}

// A move between locations, by what both ends sit in. Each step may list other ways to travel
// (a horse, a car, a spell) with their own range; the turn says when one was used.
const TRAVEL_STEP_IDS = ['inside-place', 'between-places', 'across-area', 'between-areas', 'between-regions'];

function defaultTravel(minutesPerDay) {
  const ranges = {
    'inside-place': [1, 3],
    'between-places': [5, 20],
    'across-area': [20, 60],
    'between-areas': [90, 480],
    'between-regions': [minutesPerDay, minutesPerDay * 14]
  };
  return TRAVEL_STEP_IDS.map(id => ({ id, minimumMinutes: ranges[id][0], maximumMinutes: ranges[id][1], ways: [] }));
}

function normalizeTravel(source, minutesPerDay) {
  const defaults = new Map(defaultTravel(minutesPerDay).map(step => [step.id, step]));
  const given = Array.isArray(source) ? source : [];
  return TRAVEL_STEP_IDS.map(id => {
    const step = given.find(candidate => candidate?.id === id);
    const fallback = defaults.get(id);
    const minimumMinutes = positiveInteger(step?.minimumMinutes, fallback.minimumMinutes);
    const ways = (Array.isArray(step?.ways) ? step.ways : [])
      .map((way, index) => {
        const wayMinimum = positiveInteger(way?.minimumMinutes, minimumMinutes);
        return {
          id: String(way?.id || `way-${index + 1}`).trim(),
          when: String(way?.when || '').trim(),
          minimumMinutes: wayMinimum,
          maximumMinutes: Math.max(wayMinimum, positiveInteger(way?.maximumMinutes, wayMinimum))
        };
      })
      .filter(way => way.when);
    return {
      id,
      minimumMinutes,
      maximumMinutes: Math.max(minimumMinutes, positiveInteger(step?.maximumMinutes, fallback.maximumMinutes)),
      ways
    };
  });
}

/** The range a move costs: the way the turn used, when the step lists it, else the step's own. */
function travelRange(matrix, stepId, wayId = null) {
  const step = (Array.isArray(matrix?.travel) ? matrix.travel : []).find(candidate => candidate?.id === stepId);
  if (!step) return null;
  const way = wayId ? (step.ways || []).find(candidate => candidate.id === wayId) : null;
  const source = way || step;
  return { minimumMinutes: Math.max(0, integer(source.minimumMinutes)), maximumMinutes: Math.max(0, integer(source.maximumMinutes)), wayId: way ? way.id : null };
}

const DEFAULT_TIME_MATRIX = Object.freeze(buildDefaultTimeMatrix());

const DATE_FIELDS = [
  ['startDate', 'Start date'],
  ['endDate', 'End date'],
  ['birthDate', 'Birth date'],
  ['deathDate', 'Death date'],
  ['missingDate', 'Disappearance date']
];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function parseObject(value, fallback = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value || ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function normalizeCalendar(input) {
  const source = parseObject(input, {});
  const months = Array.isArray(source.months) && source.months.length
    ? source.months.map((month, index) => ({
      id: String(month?.id || `month-${index + 1}`),
      name: String(month?.name || `Month ${index + 1}`).trim() || `Month ${index + 1}`,
      days: positiveInteger(month?.days, 30)
    }))
    : clone(DEFAULT_CALENDAR.months);
  const weekdays = Array.isArray(source.weekdays) && source.weekdays.length
    ? source.weekdays.map((name, index) => String(name || `Day ${index + 1}`).trim() || `Day ${index + 1}`)
    : clone(DEFAULT_CALENDAR.weekdays);
  const eras = Array.isArray(source.eras) && source.eras.length
    ? source.eras.map((era, index) => ({
      id: String(era?.id || `era-${index + 1}`),
      name: String(era?.name || `Era ${index + 1}`).trim() || `Era ${index + 1}`,
      shortName: String(era?.shortName || era?.name || `E${index + 1}`).trim() || `E${index + 1}`,
      direction: era?.direction === 'backward' ? 'backward' : 'forward',
      offset: integer(era?.offset, index === 0 ? 1 : 0)
    }))
    : clone(DEFAULT_CALENDAR.eras);
  const eraIds = new Set(eras.map(era => era.id));
  const seasons = Array.isArray(source.seasons)
    ? source.seasons.map((season, index) => {
      const startMonth = Math.max(1, Math.min(months.length, positiveInteger(season?.start?.month, 1)));
      const endMonth = Math.max(1, Math.min(months.length, positiveInteger(season?.end?.month, months.length)));
      return {
        id: String(season?.id || `season-${index + 1}`),
        name: String(season?.name || `Season ${index + 1}`).trim() || `Season ${index + 1}`,
        color: /^#[0-9a-f]{6}$/i.test(String(season?.color || '')) ? season.color : '#6ee7b7',
        description: String(season?.description || '').trim(),
        start: {
          month: startMonth,
          day: Math.min(months[startMonth - 1]?.days || 1, positiveInteger(season?.start?.day, 1))
        },
        end: {
          month: endMonth,
          day: Math.min(months[endMonth - 1]?.days || 1, positiveInteger(season?.end?.day, months[endMonth - 1]?.days || 1))
        }
      };
    })
    : [];
  const leapRule = source.leapRule?.type === 'gregorian'
    ? {
      type: 'gregorian',
      month: Math.max(1, Math.min(months.length, positiveInteger(source.leapRule.month, 2))),
      extraDays: positiveInteger(source.leapRule.extraDays, 1)
    }
    : { type: 'none' };
  return {
    version: 1,
    name: String(source.name || DEFAULT_CALENDAR.name).trim() || DEFAULT_CALENDAR.name,
    hoursPerDay: Math.max(1, Math.min(100, positiveInteger(source.hoursPerDay, 24))),
    minutesPerHour: 60,
    months,
    weekdays,
    epochWeekday: modulo(integer(source.epochWeekday, 1), weekdays.length),
    leapRule,
    eras,
    defaultEraId: eraIds.has(source.defaultEraId) ? source.defaultEraId : eras[eras.length - 1].id,
    seasons
  };
}

// Defaults from before travel steps, which also counted journeys. A world that never edited them
// takes the current text, or a move would count twice.
const RETIRED_GUIDANCE = new Map([
  ['local', 'Walking within the same district, patching wounds, and careful room inspections.'],
  ['transit', 'Cross-district travel, heavy crowds, minor gear repairs, and setting camp.'],
  ['macro', 'Blacksmithing, deep study, resting, and inter-city travel. Use explicit narrative duration whenever available.'],
  ['timeskip', 'Downtime, long recovery, waiting, long-distance travel, and other transitions spanning days, months, or years. A skip longer than a week has to be stated in the narrative or by the player.']
]);

// The first defaults left gaps and an overlap between ranges. A category still on them takes the
// current one; a name or range the writer changed stays.
const RETIRED_NAMES = new Map([['micro', 'Micro'], ['local', 'Local'], ['transit', 'Transit'], ['macro', 'Macro']]);
const RETIRED_RANGES = new Map([['local', [10, 15]], ['transit', [30, 60]], ['macro', [60, 480]]]);

function normalizeTimeMatrix(input, hoursPerDay = DEFAULT_CALENDAR.hoursPerDay) {
  const source = parseObject(input, {});
  const defaults = new Map(buildDefaultTimeMatrix(hoursPerDay).categories.map(category => [category.id, category]));
  const categories = ['micro', 'local', 'transit', 'macro', 'timeskip'].map(id => {
    const category = Array.isArray(source.categories)
      ? source.categories.find(candidate => candidate?.id === id)
      : null;
    const fallback = defaults.get(id);
    const retiredRange = RETIRED_RANGES.get(id);
    const onRetiredRange = Boolean(retiredRange)
      && Number(category?.minimumMinutes) === retiredRange[0]
      && Number(category?.maximumMinutes) === retiredRange[1];
    const minimumMinutes = onRetiredRange ? fallback.minimumMinutes : positiveInteger(category?.minimumMinutes, fallback.minimumMinutes);
    const name = String(category?.name || '').trim();
    return {
      id,
      name: name && name !== RETIRED_NAMES.get(id) ? name : fallback.name,
      minimumMinutes,
      maximumMinutes: onRetiredRange
        ? fallback.maximumMinutes
        : Math.max(minimumMinutes, positiveInteger(category?.maximumMinutes, fallback.maximumMinutes)),
      guidance: (() => {
        const written = String(category?.guidance || '').trim();
        return written && written !== RETIRED_GUIDANCE.get(id) ? written : fallback.guidance;
      })()
    };
  });
  return { version: 1, categories, travel: normalizeTravel(source.travel, positiveInteger(hoursPerDay, DEFAULT_CALENDAR.hoursPerDay) * 60) };
}

function getCalendar(db, workspaceId) {
  const row = db.prepare('SELECT definition_json FROM worldbuild_calendars WHERE workspace_id = ?')
    .get(workspaceId);
  if (row) return normalizeCalendar(row.definition_json);
  const calendar = normalizeCalendar(DEFAULT_CALENDAR);
  db.prepare(`
    INSERT OR IGNORE INTO worldbuild_calendars (workspace_id, definition_json, updated_at)
    VALUES (?, ?, ?)
  `).run(workspaceId, JSON.stringify(calendar), Date.now());
  return calendar;
}

function getTimeMatrix(db, workspaceId) {
  const calendar = getCalendar(db, workspaceId);
  const row = db.prepare('SELECT matrix_json FROM roleplay_time_matrices WHERE workspace_id = ?')
    .get(workspaceId);
  if (row) return normalizeTimeMatrix(row.matrix_json, calendar.hoursPerDay);
  const matrix = normalizeTimeMatrix(null, calendar.hoursPerDay);
  db.prepare(`
    INSERT OR IGNORE INTO roleplay_time_matrices (workspace_id, matrix_json, updated_at)
    VALUES (?, ?, ?)
  `).run(workspaceId, JSON.stringify(matrix), Date.now());
  return matrix;
}

function saveTimeMatrix(db, workspaceId, input) {
  const calendar = getCalendar(db, workspaceId);
  const matrix = normalizeTimeMatrix(input, calendar.hoursPerDay);
  db.prepare(`
    INSERT INTO roleplay_time_matrices (workspace_id, matrix_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET
      matrix_json = excluded.matrix_json,
      updated_at = excluded.updated_at
  `).run(workspaceId, JSON.stringify(matrix), Date.now());
  return matrix;
}

function displayYearFor(calendar, absoluteYear, preferredEraId) {
  const preferred = calendar.eras.find(era => era.id === preferredEraId);
  const ordered = preferred
    ? [preferred, ...calendar.eras.filter(era => era.id !== preferred.id)]
    : calendar.eras;
  for (const era of ordered) {
    const year = era.direction === 'backward'
      ? era.offset - absoluteYear + 1
      : absoluteYear - era.offset + 1;
    if (year >= 1) return { eraId: era.id, year };
  }
  return { eraId: calendar.defaultEraId, year: Math.max(1, Math.abs(absoluteYear)) };
}

function validateDate(calendar, input) {
  const date = parseObject(input, {});
  const era = calendar.eras.find(candidate => candidate.id === date.eraId);
  const month = integer(date.month);
  const day = integer(date.day);
  const year = integer(date.year);
  if (!era || year < 1 || month < 1 || month > calendar.months.length) return false;
  return day >= 1 && day <= daysInMonth(calendar, absoluteYearFor(calendar, date), month);
}

function clampDate(calendar, input) {
  return clampCalendarDate(calendar, parseObject(input, {}));
}

function yearForOrdinal(calendar, ordinal) {
  let low = -1000000;
  let high = 1000001;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (daysBeforeYear(calendar, middle) <= ordinal) low = middle;
    else high = middle;
  }
  return low;
}

function fromOrdinal(calendar, ordinal, preferredEraId) {
  const absoluteYear = yearForOrdinal(calendar, ordinal);
  let dayOfYear = ordinal - daysBeforeYear(calendar, absoluteYear);
  let month = 1;
  while (month < calendar.months.length) {
    const length = daysInMonth(calendar, absoluteYear, month);
    if (dayOfYear < length) break;
    dayOfYear -= length;
    month += 1;
  }
  return { ...displayYearFor(calendar, absoluteYear, preferredEraId), month, day: dayOfYear + 1 };
}

function normalizePosition(calendar, input) {
  const date = clampDate(calendar, input);
  return {
    ...date,
    hour: Math.max(0, Math.min(calendar.hoursPerDay - 1, integer(input?.hour))),
    minute: Math.max(0, Math.min(59, integer(input?.minute)))
  };
}

function addDuration(calendar, input, durationInput) {
  const duration = parseObject(durationInput, {});
  let position = normalizePosition(calendar, input);
  let absoluteYear = absoluteYearFor(calendar, position) + integer(duration.years);
  let absoluteMonth = absoluteYear * calendar.months.length + (position.month - 1) + integer(duration.months);
  absoluteYear = Math.floor(absoluteMonth / calendar.months.length);
  const month = modulo(absoluteMonth, calendar.months.length) + 1;
  const displayYear = displayYearFor(calendar, absoluteYear, position.eraId);
  position = {
    ...displayYear,
    month,
    day: Math.min(position.day, daysInMonth(calendar, absoluteYear, month)),
    hour: position.hour,
    minute: position.minute
  };
  let ordinal = toOrdinal(calendar, position) + integer(duration.days);
  let minutes = position.hour * 60 + position.minute
    + integer(duration.hours) * 60
    + integer(duration.minutes);
  const minutesPerDay = calendar.hoursPerDay * 60;
  ordinal += Math.floor(minutes / minutesPerDay);
  minutes = modulo(minutes, minutesPerDay);
  return {
    ...fromOrdinal(calendar, ordinal, position.eraId),
    hour: Math.floor(minutes / 60),
    minute: minutes % 60
  };
}

function defaultClockPosition(calendar) {
  const now = new Date();
  if (calendar.name === DEFAULT_CALENDAR.name && calendar.defaultEraId === 'ce') {
    return clampDate(calendar, {
      eraId: 'ce',
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate()
    });
  }
  return { eraId: calendar.defaultEraId, year: 1, month: 1, day: 1 };
}

function getRoleplayClock(db, workspaceId) {
  const calendar = getCalendar(db, workspaceId);
  const row = db.prepare('SELECT position_json, version FROM roleplay_time_state WHERE workspace_id = ?')
    .get(workspaceId);
  if (row) {
    const position = normalizePosition(calendar, parseObject(row.position_json, {}));
    return decoratePosition(calendar, position, row.version);
  }
  const date = defaultClockPosition(calendar);
  const now = new Date();
  const position = normalizePosition(calendar, {
    ...date,
    hour: calendar.name === DEFAULT_CALENDAR.name ? now.getHours() : 8,
    minute: calendar.name === DEFAULT_CALENDAR.name ? now.getMinutes() : 0
  });
  db.prepare(`
    INSERT OR IGNORE INTO roleplay_time_state (workspace_id, position_json, version, updated_at)
    VALUES (?, ?, 1, ?)
  `).run(workspaceId, JSON.stringify(position), Date.now());
  return decoratePosition(calendar, position, 1);
}

function seasonFor(calendar, position) {
  const ordinal = monthDayOrdinal(calendar, position.month, position.day);
  return calendar.seasons.find(season => {
    const start = monthDayOrdinal(calendar, season.start.month, season.start.day);
    const end = monthDayOrdinal(calendar, season.end.month, season.end.day);
    return start <= end
      ? ordinal >= start && ordinal <= end
      : ordinal >= start || ordinal <= end;
  }) || null;
}

function monthDayOrdinal(_calendar, month, day) {
  return month * 1000 + day;
}

function decoratePosition(calendar, position, version) {
  const normalized = normalizePosition(calendar, position);
  const era = calendar.eras.find(candidate => candidate.id === normalized.eraId);
  const weekdayIndex = modulo(toOrdinal(calendar, normalized) + calendar.epochWeekday, calendar.weekdays.length);
  return {
    ...normalized,
    version,
    monthName: calendar.months[normalized.month - 1]?.name || `Month ${normalized.month}`,
    eraName: era?.name || '',
    eraShortName: era?.shortName || '',
    weekdayName: calendar.weekdays[weekdayIndex] || '',
    season: seasonFor(calendar, normalized)
  };
}

function saveRoleplayClock(db, workspaceId, input) {
  const calendar = getCalendar(db, workspaceId);
  if (!validateDate(calendar, input)) throw new Error('Choose a valid calendar date.');
  const position = normalizePosition(calendar, input);
  const current = getRoleplayClock(db, workspaceId);
  const version = current.version + 1;
  db.prepare(`
    INSERT INTO roleplay_time_state (workspace_id, position_json, version, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET
      position_json = excluded.position_json,
      version = excluded.version,
      updated_at = excluded.updated_at
  `).run(workspaceId, JSON.stringify(position), version, Date.now());
  return decoratePosition(calendar, position, version);
}

function entityName(db, workspaceId, id) {
  if (!id) return null;
  return db.prepare('SELECT canonicalName FROM entities WHERE workspaceId = ? AND id = ?')
    .get(workspaceId, id)?.canonicalName || null;
}

function framePoint(db, workspaceId, clock, locationId) {
  return {
    position: {
      eraId: clock.eraId,
      year: clock.year,
      month: clock.month,
      day: clock.day,
      hour: clock.hour,
      minute: clock.minute
    },
    display: {
      monthName: clock.monthName,
      eraShortName: clock.eraShortName,
      weekdayName: clock.weekdayName,
      season: clock.season
    },
    locationId: locationId || null,
    locationName: entityName(db, workspaceId, locationId)
  };
}

function durationToPosition(calendar, startInput, targetInput) {
  if (!targetInput || !validateDate(calendar, targetInput)) return null;
  const start = normalizePosition(calendar, startInput);
  const target = normalizePosition(calendar, targetInput);
  const minutesPerDay = calendar.hoursPerDay * 60;
  const totalMinutes = (toOrdinal(calendar, target) - toOrdinal(calendar, start)) * minutesPerDay
    + (target.hour - start.hour) * 60
    + target.minute - start.minute;
  if (totalMinutes <= 0) return null;
  return {
    duration: {
      years: 0,
      months: 0,
      days: Math.floor(totalMinutes / minutesPerDay),
      hours: Math.floor((totalMinutes % minutesPerDay) / 60),
      minutes: totalMinutes % 60
    },
    targetPosition: target
  };
}

/**
 * An estimated advance is bounded, with the requested duration kept beside the applied one; a
 * date the narrative states is never bounded. See docs/narrative-state.md.
 */
const IMPLICIT_ADVANCE_LIMIT_DAYS = 7;
const MAX_TIMESKIP_YEARS = 100;

/** A week, unless the turn states a longer span in words; that span is then the ceiling. */
function advanceCeilingMinutes(calendar, statedSpan) {
  const implicit = IMPLICIT_ADVANCE_LIMIT_DAYS * calendar.hoursPerDay * 60;
  const stated = Math.max(0, integer(statedSpan?.minutes));
  return Math.min(Math.max(implicit, stated), spanToMinutes(calendar, 'years', MAX_TIMESKIP_YEARS));
}

function boundImplicitDuration(calendar, duration, ceilingMinutes) {
  const total = durationTotalMinutes(calendar, duration);
  if (total <= ceilingMinutes) return { duration, clamped: false };
  return { duration: minutesToDuration(calendar, ceilingMinutes), clamped: true };
}

function normalizeTimeAdvance(input, calendar = null, currentClock = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const durationInput = parseObject(input.duration, {});
  let duration = {
    years: Math.max(0, integer(durationInput.years)),
    months: Math.max(0, integer(durationInput.months)),
    days: Math.max(0, integer(durationInput.days)),
    hours: Math.max(0, integer(durationInput.hours)),
    minutes: Math.max(0, integer(durationInput.minutes))
  };
  const explicitTarget = calendar && currentClock
    ? durationToPosition(calendar, currentClock, input.targetPosition)
    : null;
  if (explicitTarget) duration = explicitTarget.duration;
  const basis = input.basis === 'explicit' ? 'explicit' : 'matrix';
  const confidence = Math.max(0, Math.min(1, Number(input.confidence) || 0));
  let clamped = false;
  let requested = null;
  if (!explicitTarget && basis !== 'explicit') {
    // Not gated on confidence: the interpreter reports 0 for ordinary advances. The bound protects the clock.
    const scale = calendar || normalizeCalendar(DEFAULT_CALENDAR);
    const bounded = boundImplicitDuration(scale, duration, advanceCeilingMinutes(scale, input.statedSpan));
    if (bounded.clamped) {
      requested = duration;
      clamped = true;
      duration = bounded.duration;
    }
  }
  if (!Object.values(duration).some(Boolean)) return null;
  return {
    actionType: String(input.actionType || 'elapsed_time').slice(0, 80),
    basis,
    duration,
    targetPosition: explicitTarget?.targetPosition ?? null,
    confidence,
    evidence: String(input.evidence || '').slice(0, 500),
    ...(clamped ? { clamped: true, requestedDuration: requested } : {})
  };
}

/**
 * Months and years need a span the text states. A strong marker ("two years later") also sets a
 * floor; a weak one ("after three months") reads the same in a flashback, so it only lifts the ceiling.
 */
const SPAN_NUMBER_WORDS = new Map([
  ['a', 1], ['an', 1], ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5],
  ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10], ['eleven', 11],
  ['twelve', 12], ['fifteen', 15], ['twenty', 20], ['thirty', 30], ['forty', 40], ['fifty', 50],
  ['hundred', 100]
]);

const SPAN_UNITS = new Map([
  ['minute', 'minutes'], ['minutes', 'minutes'],
  ['hour', 'hours'], ['hours', 'hours'],
  ['day', 'days'], ['days', 'days'],
  ['week', 'weeks'], ['weeks', 'weeks'],
  ['month', 'months'], ['months', 'months'],
  ['year', 'years'], ['years', 'years'],
  ['decade', 'decades'], ['decades', 'decades']
]);

const SPAN_UNIT_PATTERN = [...SPAN_UNITS.keys()].join('|');
const SPAN_QUANTITY_PATTERN = '\\d{1,4}|' + [...SPAN_NUMBER_WORDS.keys()].join('|');
const STRONG_TRAILING = 'later|afterwards|afterward|passed|had passed|have passed|went by|had gone by';
const WEAK_LEADING = 'after|over the next|for the next|across the next';

function spanPattern(source) {
  return new RegExp(source, 'g');
}

const SPAN_PATTERNS = [
  { strength: 'strong', pattern: spanPattern('\\b(' + SPAN_QUANTITY_PATTERN + ')\\s+(' + SPAN_UNIT_PATTERN + ')\\s+(?:' + STRONG_TRAILING + ')\\b') },
  { strength: 'weak', pattern: spanPattern('\\b(?:' + WEAK_LEADING + ')\\s+(' + SPAN_QUANTITY_PATTERN + ')\\s+(' + SPAN_UNIT_PATTERN + ')\\b') }
];

/** Fixed phrases that name a span without a quantity. */
const SPAN_PHRASES = [
  { strength: 'strong', unit: 'days', amount: 1, pattern: /\b(?:next day|next morning|the following day|the following morning)\b/ },
  { strength: 'strong', unit: 'weeks', amount: 1, pattern: /\b(?:next week|the following week)\b/ },
  { strength: 'strong', unit: 'months', amount: 1, pattern: /\b(?:next month|the following month)\b/ },
  { strength: 'strong', unit: 'years', amount: 1, pattern: /\b(?:next year|the following year)\b/ }
];

function normalizeSpanText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

function spanQuantity(token) {
  const numeric = Number(token);
  if (Number.isFinite(numeric)) return Math.max(0, Math.min(9999, Math.round(numeric)));
  return SPAN_NUMBER_WORDS.get(token) ?? 0;
}

function spanToMinutes(calendar, unit, amount) {
  const minutesPerDay = calendar.hoursPerDay * 60;
  const daysPerYear = calendar.months.reduce((total, month) => total + month.days, 0) || 365;
  const daysPerMonth = Math.max(1, Math.round(daysPerYear / Math.max(1, calendar.months.length)));
  const perUnit = {
    minutes: 1,
    hours: 60,
    days: minutesPerDay,
    weeks: minutesPerDay * Math.max(1, calendar.weekdays.length),
    months: minutesPerDay * daysPerMonth,
    years: minutesPerDay * daysPerYear,
    decades: minutesPerDay * daysPerYear * 10
  };
  return (perUnit[unit] || 0) * amount;
}

const CLOCK_NUMBERS = new Map([
  ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5], ['six', 6],
  ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10], ['eleven', 11], ['twelve', 12]
]);
const CLOCK_WORD_PATTERN = [...CLOCK_NUMBERS.keys()].join('|');

// A bare number after "at" is often a count ("at 2 doors"), so it needs minutes or a time-of-day word.
const CLOCK_COMPLEMENT = String.raw`\s*(o['’]?\s*clock|a\.?m\b\.?|p\.?m\b\.?|in the morning|in the afternoon|in the evening|at night|sharp)`;

function clockHour(hour, complement) {
  const afternoon = /afternoon|evening|night|p\.?m/.test(complement || '');
  return afternoon && hour < 12 ? hour + 12 : hour;
}

/**
 * The last stated time of day still ahead of the clock. A number counts only with minutes, a
 * time-of-day word, or after "struck".
 */
function extractClockTarget(text, startClock, calendar, futureOnly = false) {
  const source = normalizeSpanText(text);
  const candidates = [];
  const marker = futureOnly ? String.raw`until|by` : String.raw`at|until|by|struck`;
  const numeric = new RegExp(String.raw`\b(${marker})\b\s*(\d{1,2})(?:\s*:\s*(\d{2}))?(?:${CLOCK_COMPLEMENT})?`, 'g');
  for (const match of source.matchAll(numeric)) {
    const [, word, hour, minute, complement] = match;
    if (!minute && !complement && word !== 'struck') continue;
    candidates.push({ index: match.index ?? 0, hour: clockHour(Number(hour), complement), minute: Number(minute || 0) });
  }
  if (!futureOnly) {
    const words = new RegExp(String.raw`\b(at|struck)\s+(?:(half|quarter)\s+(past|to)\s+)?(${CLOCK_WORD_PATTERN})\b(?:${CLOCK_COMPLEMENT})?`, 'g');
    for (const match of source.matchAll(words)) {
      const [, word, fraction, direction, hourWord, complement] = match;
      let hour = CLOCK_NUMBERS.get(hourWord);
      let minute = 0;
      if (fraction) {
        minute = fraction === 'half' ? 30 : 15;
        if (direction === 'to') {
          if (fraction === 'half') continue;
          minute = 45;
          hour = hour === 1 ? 12 : hour - 1;
        }
      }
      if (!fraction && !complement && word !== 'struck') continue;
      candidates.push({ index: match.index ?? 0, hour: clockHour(hour, complement), minute });
    }
    // Noon is named in plans as often as in the present, so it needs a marker too.
    const noon = /\b(?:at|until|by|struck|it is|it was|it's)\s+(?:high\s+)?(?:noon|midday)\b|\b(?:noon|midday)\s+(?:struck|came|had come|arrived)\b/g;
    for (const match of source.matchAll(noon)) candidates.push({ index: match.index ?? 0, hour: 12, minute: 0 });
  }
  // A time already behind the clock is a recollection ("he was out there at half past six"),
  // and one on a later day cannot be placed from the time alone.
  const now = startClock.hour * 60 + startClock.minute;
  const target = candidates
    .filter(candidate => candidate.hour >= 0 && candidate.hour < calendar.hoursPerDay && candidate.minute >= 0 && candidate.minute < 60)
    .filter(candidate => candidate.hour * 60 + candidate.minute > now)
    .sort((left, right) => left.index - right.index)
    .at(-1);
  return target ? {
    eraId: startClock.eraId,
    year: startClock.year,
    month: startClock.month,
    day: startClock.day,
    hour: target.hour,
    minute: target.minute
  } : null;
}

const SPAN_UNIT_NAMES = ['minutes', 'hours', 'days', 'weeks', 'months', 'years', 'decades'];
const SPAN_ASSERTIONS = ['now', 'framing', 'history'];
const MIN_SPAN_EXCERPT_CHARS = 4;

// Decimal digits come in contiguous runs of ten in every script, so a digit's value is its offset.
function digitValue(char) {
  const point = char.codePointAt(0);
  let first = point;
  while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first -= 1;
  return (point - first) % 10;
}

function excerptNumbers(text) {
  return (String(text || '').match(/\p{Nd}+/gu) || []).map(run => Number([...run].map(digitValue).join('')));
}

/**
 * A span the interpreter cites holds only when its excerpt is literally in the turn and any
 * number written in digits matches the amount. An amount neither digits nor the text reading
 * confirm ("not long", a number in words) is kept as unchecked: it may lift the ceiling, never set a floor.
 */
function verifyStatedSpan(calendar, span, sourceText) {
  if (!span || typeof span !== 'object' || Array.isArray(span)) return null;
  const claim = {
    excerpt: String(span.excerpt || '').trim().slice(0, 240),
    amount: Math.max(0, integer(span.amount)),
    unit: SPAN_UNIT_NAMES.includes(span.unit) ? span.unit : null,
    asserts: SPAN_ASSERTIONS.includes(span.asserts) ? span.asserts : 'now'
  };
  if (!claim.excerpt || !claim.amount || !claim.unit) return { ...claim, verified: false, reason: 'incomplete' };
  if (normalizeEvidence(claim.excerpt).length < MIN_SPAN_EXCERPT_CHARS || !chunkContainsEvidence(sourceText, claim.excerpt)) {
    return { ...claim, verified: false, reason: 'excerpt-not-found' };
  }
  const numbers = excerptNumbers(claim.excerpt);
  const minutes = spanToMinutes(calendar, claim.unit, claim.amount);
  const read = extractElapsedSpan(calendar, claim.excerpt);
  if ((numbers.length && !numbers.includes(claim.amount)) || (read && read.minutes !== minutes)) {
    return { ...claim, verified: false, reason: 'amount-mismatch' };
  }
  return { ...claim, verified: true, amountChecked: numbers.length > 0 || Boolean(read), minutes };
}

/**
 * The span that may lift the week ceiling and, when it asserts time passing now, set a floor:
 * the interpreter's verified one first, then one read from the text. History moves nothing.
 */
function resolveStatedSpan(calendar, { claimedSpan = null, sourceText = '' } = {}) {
  const check = verifyStatedSpan(calendar, claimedSpan, sourceText);
  if (check?.verified) {
    const statedSpan = check.asserts === 'history' ? null : {
      strength: check.asserts === 'now' && check.amountChecked ? 'strong' : 'weak',
      minutes: check.minutes,
      evidence: check.excerpt,
      source: 'interpreter'
    };
    return { statedSpan, check };
  }
  const read = extractElapsedSpan(calendar, sourceText);
  return { statedSpan: read ? { ...read, source: 'text' } : null, check };
}

// What the frame keeps about a cited span, so diagnostics and the change list can say why.
function withSpanNotes(advance, timeAdvance) {
  if (!advance || !timeAdvance || typeof timeAdvance !== 'object') return advance;
  const check = timeAdvance.spanCheck;
  const stated = timeAdvance.statedSpan;
  return {
    ...advance,
    ...(stated ? { statedSpan: { strength: stated.strength, minutes: stated.minutes, evidence: stated.evidence, source: stated.source || 'text' } } : {}),
    ...(check ? { spanCheck: { excerpt: check.excerpt, amount: check.amount, unit: check.unit, asserts: check.asserts, verified: Boolean(check.verified), ...(check.verified && !check.amountChecked ? { amountChecked: false } : {}), ...(check.reason ? { reason: check.reason } : {}) } } : {})
  };
}

/**
 * The longest span the text actually asserts, in minutes, with how firmly it asserts it.
 * Returns null when the turn says nothing about elapsed time.
 */
function extractElapsedSpan(calendar, text) {
  const source = normalizeSpanText(text);
  if (!source) return null;
  let best = null;
  const consider = (strength, minutes, evidence) => {
    if (!(minutes > 0)) return;
    const rank = strength === 'strong' ? 1 : 0;
    if (best && (best.minutes > minutes || (best.minutes === minutes && best.rank >= rank))) return;
    best = { strength, rank, minutes, evidence };
  };
  for (const { strength, pattern } of SPAN_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const unit = SPAN_UNITS.get(match[2]);
      if (!unit) continue;
      consider(strength, spanToMinutes(calendar, unit, spanQuantity(match[1])), match[0].trim().slice(0, 120));
    }
  }
  for (const phrase of SPAN_PHRASES) {
    const match = phrase.pattern.exec(source);
    if (match) consider(phrase.strength, spanToMinutes(calendar, phrase.unit, phrase.amount), match[0]);
  }
  return best ? { strength: best.strength, minutes: best.minutes, evidence: best.evidence } : null;
}

// Without am or pm, a time is the nearer of its two readings on a twelve-hour clock.
function nearestHalfDay(calendar, startClock, target) {
  if (calendar.hoursPerDay !== 24) return target;
  const base = target.hour % 12;
  let best = null;
  for (const hour of [base, base + 12]) {
    const reached = durationToPosition(calendar, startClock, { ...target, hour });
    if (!reached) continue;
    const minutes = durationTotalMinutes(calendar, reached.duration);
    if (!best || minutes < best.minutes) best = { minutes, target: { ...target, hour } };
  }
  return best ? best.target : target;
}

/**
 * The turn's time advance as the frame will apply it. What a clock time in the narrative means is
 * the triage model's reading, in any language; the English parser only stands in when it gave none.
 */
function resolveTurnTimeAdvance(calendar, startClock, { timeAdvance = null, userMessage = '', narrativeResponse = '' } = {}) {
  const { statedSpan, check: spanCheck } = resolveStatedSpan(calendar, {
    claimedSpan: timeAdvance?.statedSpan,
    sourceText: `${userMessage || ''}\n${narrativeResponse || ''}`
  });
  // The clock parser only reads the current day, so a stated skip of a day or more outranks it.
  const spansDays = Boolean(statedSpan) && statedSpan.minutes >= calendar.hoursPerDay * 60;
  const parsed = spansDays ? null : extractClockTarget(narrativeResponse, startClock, calendar)
    || extractClockTarget(userMessage, startClock, calendar, true);
  const model = timeAdvance && typeof timeAdvance === 'object' && !Array.isArray(timeAdvance) ? { ...timeAdvance } : null;
  if (!parsed && !model && !statedSpan) return null;
  const current = model || {
    actionType: statedSpan ? 'stated_time_skip' : 'explicit_clock_progression',
    basis: 'matrix',
    duration: { years: 0, months: 0, days: 0, hours: 0, minutes: 0 },
    confidence: 1,
    evidence: statedSpan?.evidence || ''
  };
  if (model) {
    const kind = String(model.targetKind || 'now').toLowerCase();
    const dayPart = String(model.dayPart || '').toLowerCase();
    if (kind !== 'now') {
      current.targetPosition = null;
      if (current.basis === 'explicit') current.basis = 'matrix';
    } else if (current.targetPosition && startClock && dayPart !== 'am' && dayPart !== 'pm') {
      current.targetPosition = nearestHalfDay(calendar, startClock, current.targetPosition);
    }
    if (parsed && !current.targetPosition) current.clockCheck = { hour: parsed.hour, minute: parsed.minute };
  } else if (parsed) {
    current.basis = 'explicit';
    current.targetPosition = parsed;
    current.targetKind = 'now';
    current.dayPart = parsed.hour >= 12 ? 'pm' : 'am';
    current.evidence = current.evidence || 'Explicit narrative clock position.';
  }
  if (!Object.hasOwn(current, 'targetPosition')) current.targetPosition = null;
  if (statedSpan) current.statedSpan = statedSpan;
  else delete current.statedSpan;
  if (spanCheck) current.spanCheck = spanCheck;
  return current;
}

function durationTotalMinutes(calendar, duration) {
  const minutesPerDay = calendar.hoursPerDay * 60;
  const days = integer(duration?.days) + integer(duration?.months) * 30 + integer(duration?.years) * 365;
  return days * minutesPerDay + integer(duration?.hours) * 60 + integer(duration?.minutes);
}

function minutesToDuration(calendar, totalMinutes) {
  const minutesPerDay = calendar.hoursPerDay * 60;
  const minutes = Math.max(0, Math.round(totalMinutes));
  return {
    years: 0,
    months: 0,
    days: Math.floor(minutes / minutesPerDay),
    hours: Math.floor((minutes % minutesPerDay) / 60),
    minutes: minutes % 60
  };
}

/** The floor a Time Cost Matrix category sets, or zero when the category is not configured. */
function matrixMinimumMinutes(matrix, categoryId) {
  const categories = Array.isArray(matrix?.categories) ? matrix.categories : [];
  const category = categories.find(candidate => candidate.id === categoryId);
  return Math.max(0, integer(category?.minimumMinutes));
}

/** The most a Time Cost Matrix category allows, or zero when the category is not configured. */
function matrixMaximumMinutes(matrix, categoryId) {
  const categories = Array.isArray(matrix?.categories) ? matrix.categories : [];
  const category = categories.find(candidate => candidate.id === categoryId);
  return Math.max(0, integer(category?.maximumMinutes));
}

/** A turn that only moved costs at most its journey's category; a clock the narrative states outranks it. */
function enforceMaximumAdvance(advance, maximumMinutes, calendar) {
  if (!(maximumMinutes > 0) || !advance) return advance;
  if (advance.basis === 'explicit' || advance.targetPosition) return advance;
  if (durationTotalMinutes(calendar, advance.duration) <= maximumMinutes) return advance;
  return {
    ...advance,
    duration: minutesToDuration(calendar, maximumMinutes),
    loweredToMove: true,
    requestedDuration: advance.requestedDuration || advance.duration
  };
}

/** A journey costs at least the Time Cost Matrix minimum; a clock the narrative states outranks it. */
function enforceMinimumAdvance(advance, minimumMinutes, calendar, actionType) {
  if (!(minimumMinutes > 0)) return advance;
  if (advance?.basis === 'explicit' || advance?.targetPosition) return advance;
  const current = advance ? durationTotalMinutes(calendar, advance.duration) : 0;
  if (current >= minimumMinutes) return advance;
  return {
    actionType: advance?.actionType || actionType,
    basis: 'matrix',
    duration: minutesToDuration(calendar, minimumMinutes),
    targetPosition: null,
    confidence: advance?.confidence ?? 0,
    evidence: advance?.evidence || '',
    raisedToMinimum: true,
    ...(advance ? { requestedDuration: advance.duration } : {})
  };
}

function applyRoleplayTurnFrame(db, {
  workspaceId,
  originId,
  startClock,
  startLocationId,
  endLocationId,
  timeAdvance,
  minimumMinutes = 0,
  maximumMinutes = 0,
  minimumActionType = 'travel_between_locations'
}) {
  const existing = db.prepare(`
    SELECT start_json, end_json, advance_json FROM roleplay_message_frames
    WHERE workspace_id = ? AND origin_id = ?
  `).get(workspaceId, originId);
  if (existing) return hydrateFrame(originId, existing);
  const calendar = getCalendar(db, workspaceId);
  const currentClock = startClock || getRoleplayClock(db, workspaceId);
  // A strongly stated span is a floor of its own; a weak one reads the same in a flashback.
  const statedSpan = timeAdvance && typeof timeAdvance === 'object' ? timeAdvance.statedSpan : null;
  const statedFloor = statedSpan?.strength === 'strong' ? Math.max(0, integer(statedSpan.minutes)) : 0;
  const floorMinutes = Math.max(Math.max(0, integer(minimumMinutes)), statedFloor);
  const normalizedAdvance = withSpanNotes(enforceMaximumAdvance(enforceMinimumAdvance(
    normalizeTimeAdvance(timeAdvance, calendar, currentClock),
    floorMinutes,
    calendar,
    statedFloor >= Math.max(0, integer(minimumMinutes)) && statedFloor > 0 ? 'stated_time_skip' : minimumActionType
  ), integer(maximumMinutes) > 0 && !statedFloor ? Math.max(integer(maximumMinutes), floorMinutes) : 0, calendar), timeAdvance);
  let endClock = currentClock;
  if (normalizedAdvance) {
    const nextPosition = addDuration(calendar, currentClock, normalizedAdvance.duration);
    endClock = saveRoleplayClock(db, workspaceId, nextPosition);
    db.prepare(`
      INSERT OR IGNORE INTO roleplay_time_advances
        (workspace_id, origin_id, start_json, end_json, advance_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      workspaceId,
      originId,
      JSON.stringify(currentClock),
      JSON.stringify(endClock),
      JSON.stringify(normalizedAdvance),
      Date.now()
    );
  }
  // The player can change between turns, so each frame keeps who was being played.
  const playerEntityId = db.prepare('SELECT player_entity_id FROM roleplay_workspace_settings WHERE workspace_id = ?')
    .get(workspaceId)?.player_entity_id || null;
  const player = { playerEntityId, playerName: entityName(db, workspaceId, playerEntityId) };
  const start = { ...framePoint(db, workspaceId, currentClock, startLocationId), ...player };
  const end = { ...framePoint(db, workspaceId, endClock, endLocationId), ...player };
  const now = Date.now();
  db.prepare(`
    INSERT INTO roleplay_message_frames
      (workspace_id, origin_id, start_json, end_json, advance_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    workspaceId,
    originId,
    JSON.stringify(start),
    JSON.stringify(end),
    normalizedAdvance ? JSON.stringify(normalizedAdvance) : null,
    now,
    now
  );
  return { originId, start, end, advance: normalizedAdvance };
}

function hydrateFrame(originId, row) {
  return {
    originId,
    start: parseObject(row.start_json, {}),
    end: parseObject(row.end_json, {}),
    advance: row.advance_json ? parseObject(row.advance_json, null) : null
  };
}

function decorateFrameWeekdays(calendar, frame) {
  const decoratePoint = point => {
    if (!point?.position) return point;
    const weekdayIndex = modulo(toOrdinal(calendar, point.position) + calendar.epochWeekday, calendar.weekdays.length);
    return { ...point, display: { ...(point.display || {}), weekdayName: calendar.weekdays[weekdayIndex] || '' } };
  };
  return { ...frame, start: decoratePoint(frame.start), end: decoratePoint(frame.end) };
}

function getMessageFrames(db, workspaceId, originIds) {
  const ids = [...new Set((originIds || []).map(String).filter(Boolean))];
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const calendar = getCalendar(db, workspaceId);
  return db.prepare(`
    SELECT origin_id, start_json, end_json, advance_json
    FROM roleplay_message_frames
    WHERE workspace_id = ? AND origin_id IN (${placeholders})
  `).all(workspaceId, ...ids).map(row => decorateFrameWeekdays(calendar, hydrateFrame(row.origin_id, row)));
}

function listRecentMessageFrames(db, workspaceId, limit = 50) {
  const rows = db.prepare(`
    SELECT origin_id, start_json, end_json, advance_json, created_at
    FROM roleplay_message_frames
    WHERE workspace_id = ?
    ORDER BY created_at, origin_id
  `).all(workspaceId);
  const calendar = getCalendar(db, workspaceId);
  const start = Math.max(0, rows.length - Math.max(1, Number(limit) || 50));
  return rows.slice(start).map((row, index) => ({
    ...decorateFrameWeekdays(calendar, hydrateFrame(row.origin_id, row)),
    turnNumber: start + index + 1,
    createdAt: Number(row.created_at)
  }));
}

function formatClock(calendar, position) {
  const month = calendar.months[position.month - 1]?.name || `Month ${position.month}`;
  const era = calendar.eras.find(candidate => candidate.id === position.eraId);
  const weekdayIndex = modulo(toOrdinal(calendar, position) + calendar.epochWeekday, calendar.weekdays.length);
  return {
    date: `${position.day} ${month} ${position.year}${era?.shortName ? ` ${era.shortName}` : ''}`,
    time: `${String(position.hour).padStart(2, '0')}:${String(position.minute).padStart(2, '0')}`,
    weekday: calendar.weekdays[weekdayIndex] || ''
  };
}

function buildRoleplayTemporalContext(db, workspaceId) {
  const calendar = getCalendar(db, workspaceId);
  const clock = getRoleplayClock(db, workspaceId);
  const matrix = getTimeMatrix(db, workspaceId);
  const formatted = formatClock(calendar, clock);
  const todayEntries = getCalendarEntries(db, workspaceId, clock.year, clock.month, clock.eraId)
    .entries.filter(entry => entry.date.day === clock.day);
  return [
    '--- ROLEPLAY TIME ---',
    `Current narrative date: ${formatted.date}`,
    `Current narrative time: ${formatted.time}${formatted.weekday ? ` (${formatted.weekday})` : ''}`,
    ...(clock.season ? [`Current season: ${clock.season.name}${clock.season.description ? ` (${clock.season.description})` : ''}`] : []),
    ...(todayEntries.length
      ? ['Calendar entries today:', ...todayEntries.map(entry => describeEntryForNarrator(entry, integer(clock.hour) * 60 + integer(clock.minute)))]
      : ['Calendar entries today: none']),
    `Calendar day length: ${calendar.hoursPerDay} hours`,
    'Time cost matrix:',
    ...matrix.categories.map(category => category.id === 'timeskip'
      ? `- ${category.name}: ${category.minimumMinutes / (calendar.hoursPerDay * 60)}-${category.maximumMinutes / (calendar.hoursPerDay * 60)} calendar days (${category.minimumMinutes}-${category.maximumMinutes} minutes). ${category.guidance}`
      : `- ${category.name}: ${category.minimumMinutes}-${category.maximumMinutes} minutes. ${category.guidance}`
    ),
    `Keep line-by-line dialogue and quick actions within the ${matrix.categories[0].name} range. Never warp time.`,
    'When substantial time passes, reflect lighting, fatigue, schedules, and day changes in the narration.',
    'Explicit narrated duration takes precedence over matrix estimates.',
    'Kallamo renders date, time, location, and transitions outside the narrative text. Do not write a status header for them.',
    '--- END ROLEPLAY TIME ---'
  ].join('\n');
}

function collectInvalidDates(db, workspaceId, candidateCalendar) {
  const calendar = normalizeCalendar(candidateCalendar);
  const invalid = [];
  const rows = db.prepare(`
    SELECT id, type, canonicalName, data FROM entities
    WHERE workspaceId = ? AND status != 'proposed'
  `).all(workspaceId);
  for (const row of rows) {
    const data = parseObject(row.data, {});
    for (const [field, label] of DATE_FIELDS) {
      if ((field === 'startDate' || field === 'endDate') && (row.type !== 'Events' || data.eventNature === 'recurring')) continue;
      if ((field === 'birthDate' || field === 'deathDate' || field === 'missingDate')
        && row.type !== 'Characters' && row.type !== 'Creatures') continue;
      if ((field === 'birthDate' || field === 'deathDate' || field === 'missingDate')
        && row.type === 'Creatures' && data.scope === 'group') continue;
      if (field === 'deathDate' && data.status !== 'deceased') continue;
      if (field === 'missingDate' && data.status !== 'missing') continue;
      if (!data[field] || validateDate(calendar, data[field])) continue;
      invalid.push({
        key: `entity:${row.id}:${field}`,
        kind: 'entity',
        entityId: row.id,
        entityName: row.canonicalName,
        entityType: row.type,
        field,
        label,
        date: data[field],
        suggestedDate: clampDate(calendar, data[field])
      });
    }
    const anchor = row.type === 'Events' && data.eventNature === 'recurring'
      ? data.recurrence?.anchorDate
      : null;
    if (anchor && !validateDate(calendar, anchor)) {
      invalid.push({
        key: `entity:${row.id}:recurrence.anchorDate`,
        kind: 'entity',
        entityId: row.id,
        entityName: row.canonicalName,
        entityType: row.type,
        field: 'recurrence.anchorDate',
        label: 'Recurrence anchor',
        date: anchor,
        suggestedDate: clampDate(calendar, anchor)
      });
    }
  }
  const clockRow = db.prepare('SELECT position_json FROM roleplay_time_state WHERE workspace_id = ?').get(workspaceId);
  if (clockRow) {
    const clock = parseObject(clockRow.position_json, {});
    if (!validateDate(calendar, clock)) {
      invalid.push({
        key: 'roleplay:clock',
        kind: 'roleplay',
        label: 'Current RP date',
        date: clock,
        suggestedDate: { ...clampDate(calendar, clock), hour: clock.hour || 0, minute: clock.minute || 0 }
      });
    }
  }
  return invalid;
}

function describeDate(calendar, input) {
  const date = parseObject(input, {});
  const month = calendar.months[integer(date.month) - 1]?.name || `Month ${date.month}`;
  const era = calendar.eras.find(candidate => candidate.id === date.eraId);
  return [date.day, month, date.year, era?.shortName].filter(part => part !== undefined && part !== null && part !== '').join(' ');
}

// Adopting another calendar never blocks: entity dates move to their nearest valid day unless
// cleared, and the RP clock restarts at the new calendar's first day.
function adoptCalendar(db, workspaceId, input, clearKeys = []) {
  const calendar = normalizeCalendar(input);
  const cleared = new Set(clearKeys);
  const resolutions = collectInvalidDates(db, workspaceId, calendar).map(item => ({
    key: item.key,
    date: item.kind === 'roleplay' || cleared.has(item.key) ? null : item.suggestedDate
  }));
  return saveCalendar(db, workspaceId, calendar, resolutions);
}

function setNestedDate(data, field, value) {
  if (field === 'recurrence.anchorDate') {
    const recurrence = { ...(data.recurrence || {}) };
    if (value) recurrence.anchorDate = value;
    else delete recurrence.anchorDate;
    data.recurrence = recurrence;
  } else if (value) {
    data[field] = value;
  } else {
    delete data[field];
  }
}

function saveCalendar(db, workspaceId, input, resolutions = []) {
  const calendar = normalizeCalendar(input);
  const invalid = collectInvalidDates(db, workspaceId, calendar);
  const resolutionMap = new Map((resolutions || []).map(resolution => [resolution.key, resolution.date ?? null]));
  const unresolved = invalid.filter(item => !resolutionMap.has(item.key));
  if (unresolved.length) return { saved: false, calendar, invalid: unresolved };
  db.transaction(() => {
    for (const item of invalid) {
      const replacement = resolutionMap.get(item.key);
      if (item.kind === 'roleplay') {
        if (replacement) {
          const currentRow = db.prepare('SELECT position_json FROM roleplay_time_state WHERE workspace_id = ?').get(workspaceId);
          const current = parseObject(currentRow?.position_json, {});
          const position = normalizePosition(calendar, { ...replacement, hour: current.hour, minute: current.minute });
          db.prepare(`
            UPDATE roleplay_time_state SET position_json = ?, version = version + 1, updated_at = ?
            WHERE workspace_id = ?
          `).run(JSON.stringify(position), Date.now(), workspaceId);
        } else {
          db.prepare('DELETE FROM roleplay_time_state WHERE workspace_id = ?').run(workspaceId);
        }
        continue;
      }
      const row = db.prepare('SELECT data FROM entities WHERE workspaceId = ? AND id = ?').get(workspaceId, item.entityId);
      if (!row) continue;
      const data = parseObject(row.data, {});
      setNestedDate(data, item.field, replacement ? clampDate(calendar, replacement) : null);
      db.prepare('UPDATE entities SET data = ?, last_modified = ? WHERE workspaceId = ? AND id = ?')
        .run(JSON.stringify(data), Date.now(), workspaceId, item.entityId);
    }
    db.prepare(`
      INSERT INTO worldbuild_calendars (workspace_id, definition_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET
        definition_json = excluded.definition_json,
        updated_at = excluded.updated_at
    `).run(workspaceId, JSON.stringify(calendar), Date.now());
  })();
  return { saved: true, calendar, invalid: [] };
}

function compareDates(calendar, left, right) {
  return toOrdinal(calendar, left) - toOrdinal(calendar, right);
}

function recurrenceMatches(calendar, anchor, recurrence, date) {
  if (compareDates(calendar, date, anchor) < 0) return false;
  const interval = positiveInteger(recurrence.interval, 1);
  const unit = ['day', 'week', 'month', 'year'].includes(recurrence.unit) ? recurrence.unit : 'year';
  if (unit === 'year') {
    const difference = absoluteYearFor(calendar, date) - absoluteYearFor(calendar, anchor);
    return difference >= 0 && difference % interval === 0
      && date.month === anchor.month && date.day === anchor.day;
  }
  if (unit === 'month') {
    const difference = (
      absoluteYearFor(calendar, date) * calendar.months.length + date.month
    ) - (
      absoluteYearFor(calendar, anchor) * calendar.months.length + anchor.month
    );
    return difference >= 0 && difference % interval === 0 && date.day === anchor.day;
  }
  const weekdays = unit === 'week' ? recurrenceWeekdays(calendar, recurrence) : [];
  if (weekdays.length) {
    const length = calendar.weekdays.length;
    const dateOrdinal = toOrdinal(calendar, date);
    if (!weekdays.includes(modulo(dateOrdinal + calendar.epochWeekday, length))) return false;
    // Weeks are counted from the anchor's week, so "every 2 weeks" keeps the same weeks whichever day is picked.
    const weekStart = ordinal => ordinal - modulo(ordinal + calendar.epochWeekday, length);
    return ((weekStart(dateOrdinal) - weekStart(toOrdinal(calendar, anchor))) / length) % interval === 0;
  }
  const divisor = interval * (unit === 'week' ? calendar.weekdays.length : 1);
  return (toOrdinal(calendar, date) - toOrdinal(calendar, anchor)) % divisor === 0;
}

// The days of the world's week a weekly event falls on. None picked keeps the anchor's own day,
// and a day the calendar no longer has is dropped.
function recurrenceWeekdays(calendar, recurrence) {
  const length = calendar.weekdays.length;
  const picked = Array.isArray(recurrence?.weekdays) ? recurrence.weekdays : [];
  return [...new Set(picked.map(Number).filter(index => Number.isInteger(index) && index >= 0 && index < length))]
    .sort((left, right) => left - right);
}

// How many days each occurrence lasts. A weekly event repeats on its own days instead.
function recurrenceDurationDays(recurrence) {
  if (recurrence?.unit === 'week') return 1;
  return Math.min(positiveInteger(recurrence?.durationDays, 1), 366);
}

// Which day of an occurrence the date is, or null when the event does not run that day.
// An occurrence that started last month still reaches into this one.
function recurrenceSpan(calendar, anchor, recurrence, date) {
  const length = recurrenceDurationDays(recurrence);
  const ordinal = toOrdinal(calendar, date);
  for (let offset = 0; offset < length; offset += 1) {
    const start = offset ? fromOrdinal(calendar, ordinal - offset, date.eraId) : date;
    if (recurrenceMatches(calendar, anchor, recurrence, start)) return { day: offset + 1, of: length };
  }
  return null;
}

function timeMinutes(calendar, value) {
  const time = parseObject(value, null);
  if (!time) return null;
  const hour = Number(time.hour);
  const minute = Number(time.minute ?? 0);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour >= calendar.hoursPerDay || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

// An event's hours as minutes of the day. Without `until` the event is a single moment.
function eventHours(calendar, data) {
  const hours = parseObject(data?.hours, null);
  const from = hours ? timeMinutes(calendar, hours.from) : null;
  if (from == null) return null;
  return { from, until: timeMinutes(calendar, hours.until) };
}

// What the hours mean on one day of the event. A recurring event keeps its hours every day; a
// one-time event opens on its first day and closes on its last, running all day in between.
function dayWindow(hours, span, recurring) {
  if (!hours) return null;
  const single = recurring || span.of === 1;
  if (hours.until == null && single) return { start: hours.from, end: null, moment: true };
  if (single) return { start: hours.from, end: hours.until };
  if (span.day === 1) return { start: hours.from, end: null };
  if (span.day === span.of && hours.until != null) return { start: null, end: hours.until };
  return null;
}

function scheduleDetail(hours, span, recurring) {
  return {
    ...(span.of > 1 ? { span } : {}),
    ...(hours ? { hours, window: dayWindow(hours, span, recurring) } : {})
  };
}

function formatMinutes(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function formatWait(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} h` : '', rest ? `${rest} min` : ''].filter(Boolean).join(' ') || 'under a minute';
}

// The narrator's reading of an event's hours against the story clock.
function describeWindow(window, now) {
  if (!window) return 'all day';
  const { start, end } = window;
  if (window.moment) return now < start ? `at ${formatMinutes(start)}, in ${formatWait(start - now)}` : `at ${formatMinutes(start)}, already past`;
  if (start != null && end != null) {
    const range = `${formatMinutes(start)} to ${formatMinutes(end)}`;
    if (now < start) return `${range}, starts in ${formatWait(start - now)}`;
    if (end <= start) return `${range}, under way, ends tomorrow at ${formatMinutes(end)}`;
    return now < end ? `${range}, under way, ends in ${formatWait(end - now)}` : `${range}, over for today`;
  }
  if (start != null) return now < start ? `from ${formatMinutes(start)}, starts in ${formatWait(start - now)}` : `from ${formatMinutes(start)}, under way`;
  return now < end ? `until ${formatMinutes(end)}, ends in ${formatWait(end - now)}` : `until ${formatMinutes(end)}, over`;
}

function describeEntryForNarrator(entry, now) {
  const parts = [entry.kind];
  if (entry.span) parts.push(`day ${entry.span.day} of ${entry.span.of}`);
  if (entry.hours) parts.push(describeWindow(entry.window, now));
  return `- ${entry.title} (${parts.join(', ')})`;
}

function getCalendarEntries(db, workspaceId, year, month, eraId) {
  const calendar = getCalendar(db, workspaceId);
  const dateBase = clampDate(calendar, { eraId: eraId || calendar.defaultEraId, year, month, day: 1 });
  const absoluteYear = absoluteYearFor(calendar, dateBase);
  const length = daysInMonth(calendar, absoluteYear, dateBase.month);
  const rows = db.prepare(`
    SELECT id, type, canonicalName, data FROM entities
    WHERE workspaceId = ? AND status != 'proposed'
      AND type IN ('Events', 'Characters', 'Creatures')
  `).all(workspaceId);
  const occurrenceRows = db.prepare(`
    SELECT occurrences.occurrence_id AS id, occurrences.event_entity_id AS eventEntityId,
      occurrences.title, occurrences.start_date_json AS startDateJson,
      occurrences.end_date_json AS endDateJson, event_entities.data AS eventData
    FROM worldbuild_event_occurrences occurrences
    JOIN narrative_events events
      ON events.workspace_id = occurrences.workspace_id
      AND events.event_id = occurrences.narrative_event_id
    LEFT JOIN entities event_entities
      ON event_entities.workspaceId = occurrences.workspace_id
      AND event_entities.id = occurrences.event_entity_id
    WHERE occurrences.workspace_id = ? AND occurrences.archived = 0 AND events.status = 'approved'
  `).all(workspaceId).flatMap(row => {
    const startDate = parseObject(row.startDateJson, null);
    if (!startDate || !validateDate(calendar, startDate)) return [];
    const endDate = parseObject(row.endDateJson, null);
    const eventData = parseObject(row.eventData, {});
    const secret = hiddenFields(eventData);
    return [{ ...row, category: eventData.category || eventData.eventCategory || null, startDate, endDate: endDate && validateDate(calendar, endDate) ? endDate : startDate, hidden: secret.includes('date') }];
  });
  const entries = [];
  for (let day = 1; day <= length; day += 1) {
    const date = { ...dateBase, day };
    for (const row of rows) {
      const data = parseObject(row.data, {});
      // A date the reader hides would show itself just by sitting on a day, so the entry says so.
      const secret = new Set(hiddenFields(data));
      if (row.type === 'Events') {
        const hidden = secret.has('date');
        const hasRecordedOccurrence = occurrenceRows.some(occurrence => occurrence.eventEntityId === row.id
          && compareDates(calendar, date, occurrence.startDate) >= 0
          && compareDates(calendar, date, occurrence.endDate) <= 0);
        const nature = data.eventNature === 'recurring' ? 'recurring' : 'one-time';
        const hours = eventHours(calendar, data);
        if (nature === 'recurring') {
          const anchor = data.recurrence?.anchorDate || data.startDate;
          const span = !hasRecordedOccurrence && anchor && validateDate(calendar, anchor)
            ? recurrenceSpan(calendar, anchor, data.recurrence || {}, date)
            : null;
          if (span) {
            entries.push({ id: `${row.id}:${toOrdinal(calendar, date)}`, entityId: row.id, date, title: row.canonicalName, kind: 'recurring-event', category: data.category || data.eventCategory || null, entityType: row.type, hidden, ...scheduleDetail(hours, span, true) });
          }
        } else if (!hasRecordedOccurrence && data.startDate && validateDate(calendar, data.startDate)) {
          const endDate = data.endDate && validateDate(calendar, data.endDate) ? data.endDate : data.startDate;
          if (compareDates(calendar, date, data.startDate) >= 0 && compareDates(calendar, date, endDate) <= 0) {
            const span = {
              day: compareDates(calendar, date, data.startDate) + 1,
              of: compareDates(calendar, endDate, data.startDate) + 1
            };
            entries.push({ id: `${row.id}:${toOrdinal(calendar, date)}`, entityId: row.id, date, title: row.canonicalName, kind: 'event', category: data.category || data.eventCategory || null, entityType: row.type, hidden, ...scheduleDetail(hours, span, false) });
          }
        }
        continue;
      }
      const isIndividual = row.type === 'Characters' || (data.scope || 'individual') !== 'group';
      if (!isIndividual) continue;
      const activeDeathDate = data.status === 'deceased' ? data.deathDate : null;
      if (data.birthDate && data.showBirthday && date.month === data.birthDate.month && date.day === data.birthDate.day) {
        const afterBirth = compareDates(calendar, date, data.birthDate) >= 0;
        const beforeDeath = !activeDeathDate || compareDates(calendar, date, activeDeathDate) <= 0;
        if (afterBirth && beforeDeath) {
          entries.push({ id: `${row.id}:birthday:${toOrdinal(calendar, date)}`, entityId: row.id, date, title: `${row.canonicalName}'s birthday`, kind: 'birthday', entityType: row.type, hidden: secret.has('birthDate') });
        }
      }
      for (const [field, kind, suffix] of [
        ['birthDate', 'birth', 'was born'],
        [data.status === 'deceased' ? 'deathDate' : null, 'death', 'died'],
        [data.status === 'missing' ? 'missingDate' : null, 'missing', 'disappeared']
      ]) {
        const marker = field ? data[field] : null;
        if (marker && compareDates(calendar, date, marker) === 0) {
          entries.push({ id: `${row.id}:${kind}`, entityId: row.id, date, title: `${row.canonicalName} ${suffix}`, kind, entityType: row.type, hidden: secret.has(field) || (kind !== 'birth' && secret.has('status')) });
        }
      }
    }
    for (const occurrence of occurrenceRows) {
      if (compareDates(calendar, date, occurrence.startDate) < 0 || compareDates(calendar, date, occurrence.endDate) > 0) continue;
      entries.push({
        id: `${occurrence.id}:${toOrdinal(calendar, date)}`,
        entityId: occurrence.eventEntityId,
        date,
        title: occurrence.title,
        kind: 'event-occurrence',
        category: occurrence.category,
        entityType: 'Events',
        hidden: occurrence.hidden
      });
    }
  }
  const firstWeekday = modulo(toOrdinal(calendar, dateBase) + calendar.epochWeekday, calendar.weekdays.length);
  return {
    calendar,
    year: dateBase.year,
    month: dateBase.month,
    eraId: dateBase.eraId,
    daysInMonth: length,
    firstWeekday,
    season: seasonFor(calendar, dateBase),
    entries: entries.sort((left, right) => left.date.day - right.date.day || left.title.localeCompare(right.title))
  };
}

module.exports = {
  DEFAULT_CALENDAR,
  DEFAULT_TIME_MATRIX,
  addDuration,
  applyRoleplayTurnFrame,
  buildRoleplayTemporalContext,
  durationTotalMinutes,
  advanceCeilingMinutes,
  extractElapsedSpan,
  extractClockTarget,
  resolveTurnTimeAdvance,
  matrixMinimumMinutes,
  matrixMaximumMinutes,
  travelRange,
  TRAVEL_STEP_IDS,
  minutesToDuration,
  adoptCalendar,
  ageAt,
  derivedAge,
  collectInvalidDates,
  compareDates,
  describeDate,
  formatClock,
  getCalendar,
  getCalendarEntries,
  getMessageFrames,
  listRecentMessageFrames,
  getRoleplayClock,
  getTimeMatrix,
  normalizeCalendar,
  normalizeTimeAdvance,
  normalizeTimeMatrix,
  resolveStatedSpan,
  verifyStatedSpan,
  saveCalendar,
  saveRoleplayClock,
  saveTimeMatrix,
  validateDate
};
