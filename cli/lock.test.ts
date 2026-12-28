import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LOCK,
  dayEndAfter,
  dayEndLabel,
  isLockMode,
  lockTimeLabel,
  parseDayEnd,
} from './lock';

const IST = 'Asia/Kolkata';
const LONDON = 'Europe/London';
const NEW_YORK = 'America/New_York';

/** When an unlock ends with the default day end, in India. */
const lockAfter = (unlocked: string) => dayEndAfter(Date.parse(unlocked), DEFAULT_LOCK.dayEnd, IST);

describe('day end', () => {
  it('locks at the next 04:00 after an unlock at 10:00', () => {
    const unlocked = Date.parse('2026-12-07T10:00:00+05:30');
    expect(dayEndAfter(unlocked, '04:00', IST)).toBe(Date.parse('2026-12-08T04:00:00+05:30'));
  });

  it('skips a day end under an hour away', () => {
    const at330 = Date.parse('2026-12-07T03:30:00+05:30');
    expect(dayEndAfter(at330, '04:00', IST)).toBe(Date.parse('2026-12-08T04:00:00+05:30'));
    const at355 = Date.parse('2026-12-07T03:55:00+05:30');
    expect(dayEndAfter(at355, '04:00', IST)).toBe(Date.parse('2026-12-08T04:00:00+05:30'));
    const at300 = Date.parse('2026-12-07T03:00:00+05:30');
    expect(dayEndAfter(at300, '04:00', IST)).toBe(Date.parse('2026-12-07T04:00:00+05:30'));
  });

  it('is midnight by default, at least an hour after the unlock', () => {
    expect(DEFAULT_LOCK).toEqual({ mode: 'day', dayEnd: '00:00' });
    const midnight = Date.parse('2026-12-08T00:00:00+05:30');
    const nextMidnight = Date.parse('2026-12-09T00:00:00+05:30');
    expect(lockAfter('2026-12-07T14:00:00+05:30')).toBe(midnight);
    expect(lockAfter('2026-12-07T23:00:00+05:30')).toBe(midnight);
    expect(lockAfter('2026-12-07T23:30:00+05:30')).toBe(nextMidnight);
    expect(lockAfter('2026-12-08T00:00:00+05:30')).toBe(nextMidnight);
    // Across the end of a year.
    expect(lockAfter('2026-12-31T23:30:00+05:30')).toBe(Date.parse('2027-01-02T00:00:00+05:30'));
  });

  it('takes a custom day end', () => {
    const unlocked = Date.parse('2026-12-07T10:00:00+05:30');
    expect(dayEndAfter(unlocked, '23:30', IST)).toBe(Date.parse('2026-12-07T23:30:00+05:30'));
  });

  it('counts from the new local time after a zone change', () => {
    // 10:00 in India is 04:30 in London, so the London day ends at 04:00 the next morning.
    const unlocked = Date.parse('2026-12-07T10:00:00+05:30');
    expect(dayEndAfter(unlocked, '04:00', LONDON)).toBe(Date.parse('2026-12-08T04:00:00Z'));
  });

  it('follows daylight saving time', () => {
    // New York moves its clocks back on 1 Nov 2026: 04:00 is then UTC-5.
    const unlocked = Date.parse('2026-10-31T12:00:00-04:00');
    expect(dayEndAfter(unlocked, '04:00', NEW_YORK)).toBe(Date.parse('2026-11-01T04:00:00-05:00'));
  });
});

describe('day end input', () => {
  it('reads 24-hour times', () => {
    expect(parseDayEnd('04:00')).toBe('04:00');
    expect(parseDayEnd('4:30')).toBe('04:30');
    expect(parseDayEnd('23:59')).toBe('23:59');
  });

  it('refuses anything else', () => {
    for (const text of ['24:00', '4', '4am', '12:60', '', '04:00:00']) {
      expect(parseDayEnd(text)).toBeUndefined();
    }
  });

  it('shows a 12-hour clock', () => {
    expect(dayEndLabel(DEFAULT_LOCK.dayEnd)).toBe('12:00 am');
    expect(dayEndLabel('04:00')).toBe('4:00 am');
    expect(dayEndLabel('23:30')).toBe('11:30 pm');
  });
});

it('knows the lock modes', () => {
  for (const mode of ['day', 'manual', 'idle']) expect(isLockMode(mode)).toBe(true);
  for (const mode of ['never', '', undefined]) expect(isLockMode(mode)).toBe(false);
});

describe('lock time label', () => {
  const at = Date.parse('2026-12-08T04:00:00+05:30');
  it('adds the date when it isn’t today', () => {
    const now = Date.parse('2026-12-07T10:00:00+05:30');
    expect(lockTimeLabel(at, now, IST)).toBe('4:00 am IST (Tue 8 Dec)');
  });
  it('leaves it out when it is', () => {
    const now = Date.parse('2026-12-08T01:00:00+05:30');
    expect(lockTimeLabel(at, now, IST)).toBe('4:00 am IST');
  });
});
