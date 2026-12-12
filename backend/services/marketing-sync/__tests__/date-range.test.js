// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { resolvePeriod, shiftDate, todayInTimezone } from '../date-range.js';

describe('marketing sync date ranges', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');

  it('uses completed Moscow dates and a seven-day lookback', () => {
    expect(todayInTimezone('Europe/Moscow', now)).toBe('2026-12-08');
    expect(resolvePeriod({ lookback_days: 7, timezone: 'Europe/Moscow' }, now)).toEqual({
      date1: '2026-12-01', date2: '2026-12-07',
    });
  });

  it('accepts an explicit completed baseline', () => {
    expect(resolvePeriod({
      date1: '2026-11-01', date2: '2026-12-07', lookback_days: 7, timezone: 'Europe/Moscow',
    }, now)).toEqual({ date1: '2026-11-01', date2: '2026-12-07' });
  });

  it('rejects current/future dates and impossible dates', () => {
    expect(() => resolvePeriod({ date1: '2026-12-08', date2: '2026-12-08', timezone: 'Europe/Moscow' }, now))
      .toThrow('Only completed dates');
    expect(() => shiftDate('2026-02-30', 1)).toThrow('Invalid date');
  });
});
