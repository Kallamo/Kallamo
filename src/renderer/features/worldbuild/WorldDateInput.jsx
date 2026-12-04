import React, { createContext, useContext } from 'react';
import { CalendarDays, X } from 'lucide-react';
import SelectMenu from '../../components/ui/SelectMenu';
import NumberInput from '../../components/ui/NumberInput';

const COMPOUND_SEGMENT = 'min-w-0 bg-surface-input px-1.5 py-1.5 transition-colors focus-within:bg-surface-hover/45';
const COMPOUND_LABEL = 'block text-xs font-medium text-text-muted';
const COMPOUND_NUMBER = 'min-h-9 w-full bg-transparent px-1.5 text-sm font-medium tabular-nums text-text-primary outline-none';

function daysInMonth(calendar, date) {
  const era = calendar.eras?.find(item => item.id === date.eraId);
  const absoluteYear = era?.direction === 'backward'
    ? Number(era.offset || 0) - (Number(date.year) - 1)
    : Number(era?.offset || 0) + (Number(date.year) - 1);
  const leapDay = calendar.leapRule?.type === 'gregorian'
    && calendar.leapRule.month === Number(date.month)
    && absoluteYear % 4 === 0
    && (absoluteYear % 100 !== 0 || absoluteYear % 400 === 0)
      ? Number(calendar.leapRule.extraDays || 1)
      : 0;
  return (calendar.months?.[Number(date.month) - 1]?.days || 1) + leapDay;
}

/**
 * The day before or after, inside the same era. Crossing into another era returns null, since
 * era order lives in the calendar's offsets and a step there is rarely what someone means.
 */
export function stepWorldDay(calendar, date, delta) {
  if (!calendar || !date) return null;
  const months = calendar.months?.length || 1;
  const backward = calendar.eras?.find(item => item.id === date.eraId)?.direction === 'backward';
  let { year, month, day } = { year: Number(date.year), month: Number(date.month), day: Number(date.day) + delta };
  if (day < 1) {
    month -= 1;
    if (month < 1) { month = months; year += backward ? 1 : -1; }
    day = daysInMonth(calendar, { ...date, year, month });
  } else if (day > daysInMonth(calendar, { ...date, year, month })) {
    day = 1;
    month += 1;
    if (month > months) { month = 1; year += backward ? -1 : 1; }
  }
  if (year < 1) return null;
  return { ...date, year, month, day };
}

export function formatWorldDate(calendar, value, includeTime = false) {
  if (!calendar || !value) return '';
  const month = calendar.months?.[Number(value.month) - 1]?.name || `Month ${value.month}`;
  const era = calendar.eras?.find(item => item.id === value.eraId)?.shortName;
  const date = `${value.day} ${month} ${value.year}${era ? ` ${era}` : ''}`;
  if (!includeTime) return date;
  return `${date} | ${String(value.hour ?? 0).padStart(2, '0')}:${String(value.minute ?? 0).padStart(2, '0')}`;
}

// The story day of the open world. An empty date starts there instead of on the first day
// of the calendar, since most dates people add sit near the story.
export const StoryDayContext = createContext(null);

// The one date control in the app. While empty it shows a button, not fields filled with a
// default nobody chose.
export default function WorldDateInput({
  calendar,
  value,
  onChange,
  includeTime = false,
  allowClear = true,
  label = 'World date',
  emptyLabel = 'Set date',
  seedValue = null,
  disabled = false,
  className = '',
  ...rest
}) {
  const storyDay = useContext(StoryDayContext);
  if (!calendar) return null;
  const storySeed = storyDay?.year ? {
    eraId: storyDay.eraId, year: storyDay.year, month: storyDay.month, day: storyDay.day,
    ...(includeTime ? { hour: storyDay.hour ?? 8, minute: storyDay.minute ?? 0 } : {})
  } : null;
  const defaultDate = {
    eraId: calendar.defaultEraId,
    year: 1,
    month: 1,
    day: 1,
    ...(includeTime ? { hour: 8, minute: 0 } : {}),
    ...(seedValue || storySeed || {})
  };
  const date = value || defaultDate;
  const set = patch => onChange({ ...date, ...patch });
  const setCalendarPart = patch => {
    const next = { ...date, ...patch };
    onChange({ ...next, day: clampInteger(next.day, 1, daysInMonth(calendar, next)) });
  };
  const maxDay = daysInMonth(calendar, date);

  if (!value) {
    return (
      <fieldset className={`min-w-0 ${className}`} aria-describedby={rest['aria-describedby']}>
        <legend className="sr-only">{label}</legend>
        <button
          type="button"
          onClick={() => onChange(defaultDate)}
          disabled={disabled}
          className="inline-flex min-h-10 w-fit items-center gap-2 rounded-control border border-border-default bg-surface-input/45 px-3 text-sm font-semibold text-text-secondary transition-[color,border-color] hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-55"
        >
          <CalendarDays className="h-4 w-4 text-text-muted" aria-hidden="true" />{emptyLabel}
        </button>
      </fieldset>
    );
  }

  return (
      <fieldset className={`@container min-w-min ${className}`} aria-describedby={rest['aria-describedby']}>
        <legend className="sr-only">{label}</legend>
        <div className="flex min-w-0 items-start gap-1.5">
        <div className={`grid min-w-0 flex-1 gap-2 ${includeTime ? '@min-[34rem]:grid-cols-[minmax(0,1fr)_11rem]' : ''}`}>
          <div className="min-w-0" role="group" aria-label={`${label} date`}>
            {includeTime ? <span className={`${COMPOUND_LABEL} mb-1.5 px-1`}>Date</span> : null}
            <div className="overflow-hidden rounded-card border border-border-default bg-border-subtle transition-[border-color,box-shadow] focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15">
              {/* Day, month, year and era share a line when there is room; in a narrow panel the era takes its own row instead of squeezing the month. */}
              <div className="grid grid-cols-[minmax(2.75rem,0.55fr)_minmax(5.75rem,1.45fr)_minmax(3.75rem,0.7fr)] gap-px bg-border-subtle @min-[24rem]:grid-cols-[minmax(2.75rem,0.55fr)_minmax(5.75rem,1.45fr)_minmax(3.75rem,0.7fr)_minmax(3.25rem,0.9fr)]">
                <CompoundNumberField
                  label="Day"
                  ariaLabel={`${label} day`}
                  min="1"
                  max={maxDay}
                  value={date.day}
                  onChange={day => set({ day })}
                />
                <div className={COMPOUND_SEGMENT}>
                  <span className={COMPOUND_LABEL}>Month</span>
                  <SelectMenu unboxed ariaLabel={`${label} month`} value={date.month} onChange={month => setCalendarPart({ month: Number(month) })} options={calendar.months.map((month, index) => ({ value: index + 1, label: month.name }))} />
                </div>
                <CompoundNumberField
                  label="Year"
                  ariaLabel={`${label} year`}
                  min="1"
                  value={date.year}
                  onChange={year => setCalendarPart({ year })}
                />
                <div className={`${COMPOUND_SEGMENT} col-span-3 @min-[24rem]:col-span-1`}>
                  <span className={COMPOUND_LABEL}>Era</span>
                  <SelectMenu unboxed ariaLabel={`${label} era`} value={date.eraId} onChange={eraId => setCalendarPart({ eraId })} options={calendar.eras.map(era => ({ value: era.id, label: era.shortName || era.name }))} />
                </div>
              </div>
            </div>
          </div>

          {includeTime && (
            <div className="min-w-0" role="group" aria-label={`${label} time`}>
              <span className={`${COMPOUND_LABEL} mb-1.5 px-1`}>Time</span>
              <div className="grid grid-cols-[1fr_auto_1fr] overflow-hidden rounded-card border border-border-default bg-border-subtle transition-[border-color,box-shadow] focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15">
                <CompoundNumberField
                  label="Hour"
                  ariaLabel={`${label} hour`}
                  min="0"
                  max={calendar.hoursPerDay - 1}
                  value={date.hour ?? 0}
                  onChange={hour => set({ hour })}
                />
                <span aria-hidden="true" className="flex items-end bg-surface-input pb-2.5 text-sm font-semibold text-text-subtle">:</span>
                <CompoundNumberField
                  label="Minute"
                  ariaLabel={`${label} minute`}
                  min="0"
                  max="59"
                  value={date.minute ?? 0}
                  onChange={minute => set({ minute })}
                />
              </div>
            </div>
          )}
        </div>

        {allowClear && value && (
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label={`Clear ${label.toLowerCase()}`}
            data-tooltip="Clear date"
            className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-text-muted transition-colors hover:bg-status-danger/10 hover:text-status-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${includeTime ? 'mt-6' : 'mt-2'}`}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        </div>
      </fieldset>
  );
}

function CompoundNumberField({ label, ariaLabel, min, max, value, onChange }) {
  return (
    <label className={COMPOUND_SEGMENT}>
      <span className={COMPOUND_LABEL}>{label}</span>
      <NumberInput className={COMPOUND_NUMBER} aria-label={ariaLabel} min={min} max={max} value={value} onChange={onChange} />
    </label>
  );
}

function clampInteger(value, minimum, maximum = Number.POSITIVE_INFINITY) {
  const parsed = Math.trunc(Number(value));
  const safe = Number.isFinite(parsed) ? parsed : minimum;
  return Math.max(minimum, Math.min(maximum, safe));
}
