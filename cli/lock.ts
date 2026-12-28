import { readlinkSync } from 'node:fs';

/**
 * When an unlocked CLI locks again, set per Mac in `config.json`.
 * - `day`: unlocked until the day ends (`dayEnd`, local time). Idle time never locks it.
 * - `manual`: unlocked until `keys lock`. No time locks it.
 * - `idle`: locks 10 minutes after the last request, or on the vault's own auto-lock.
 */
export type LockMode = 'day' | 'manual' | 'idle';

export interface LockSettings {
  mode: LockMode;
  /** When the day ends, 24-hour `HH:MM` local time. */
  dayEnd: string;
}

export const LOCK_MODES: readonly LockMode[] = ['day', 'manual', 'idle'];
export const DEFAULT_LOCK: LockSettings = { mode: 'day', dayEnd: '00:00' };

/** An unlock always lasts at least this long: a day end closer than this counts from the next one. */
export const MIN_UNLOCK_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const SECOND_MS = 1000;

const TIME = /^(\d{1,2}):(\d{2})$/;
const HOURS_PER_DAY = 24;
const MINUTES_PER_HOUR = 60;

export function isLockMode(value: unknown): value is LockMode {
  return typeof value === 'string' && (LOCK_MODES as readonly string[]).includes(value);
}

/** A 24-hour `H:MM` or `HH:MM` as `HH:MM`; undefined when it isn't a time of day. */
export function parseDayEnd(text: string): string | undefined {
  const match = TIME.exec(text.trim());
  if (!match) return undefined;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours >= HOURS_PER_DAY || minutes >= MINUTES_PER_HOUR) return undefined;
  return `${String(hours).padStart(2, '0')}:${match[2]}`;
}

/**
 * This Mac's time zone, read fresh each call so a zone change applies to a running
 * agent: `TZ` when set, else the `/etc/localtime` link, else what Node started with.
 */
export function systemTimeZone(env: NodeJS.ProcessEnv = process.env): string {
  const candidates = [env.TZ];
  try {
    candidates.push(readlinkSync('/etc/localtime').split('zoneinfo/')[1]);
  } catch {
    // No link (some Linux setups): fall back to Node's zone.
  }
  for (const zone of candidates) if (zone && isTimeZone(zone)) return zone;
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function isTimeZone(zone: string): boolean {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone !== '';
  } catch {
    return false;
  }
}

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallTime(ms: number, timeZone: string): WallTime {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(ms);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/** The zone's offset from UTC at this instant. */
function offsetMs(ms: number, timeZone: string): number {
  const w = wallTime(ms, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(ms / SECOND_MS) * SECOND_MS;
}

/** The instant a wall-clock time happens in the zone (a time skipped by DST lands just after). */
function instantOf(year: number, month: number, day: number, hm: string, timeZone: string) {
  const [hour = 0, minute = 0] = hm.split(':').map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - offsetMs(guess, timeZone);
  return guess - offsetMs(first, timeZone);
}

/**
 * When an unlock at `unlockedAt` ends in day mode: the first `dayEnd` at least
 * `MIN_UNLOCK_MS` after it, in `timeZone`. Call it with the current zone on each
 * check, so a zone change counts from the new local time.
 */
export function dayEndAfter(unlockedAt: number, dayEnd: string, timeZone: string): number {
  const earliest = unlockedAt + MIN_UNLOCK_MS;
  const w = wallTime(earliest, timeZone);
  for (let offset = 0; ; offset++) {
    const date = new Date(Date.UTC(w.year, w.month - 1, w.day + offset));
    const at = instantOf(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      dayEnd,
      timeZone,
    );
    if (at >= earliest) return at;
    if (offset > 2) return earliest + DAY_MS;
  }
}

/** Locales tried for a zone's short name, so India shows IST and New York EST, not GMT+x. */
const ZONE_NAME_LOCALES = ['en-US', 'en-GB', 'en-IN', 'en-AU'];
const OFFSET_NAME = /^GMT[+-]/;

function zoneName(ms: number, timeZone: string): string {
  const names = ZONE_NAME_LOCALES.map(
    (locale) =>
      new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short' })
        .formatToParts(ms)
        .find((p) => p.type === 'timeZoneName')?.value ?? '',
  );
  return names.find((n) => n && !OFFSET_NAME.test(n)) ?? names[0] ?? timeZone;
}

/** A time of day on a 12-hour clock, like `4:00 am`. */
export function clockTime(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(ms)
    .replace(/\s?([AP])M$/, (_, half: string) => ` ${half.toLowerCase()}m`);
}

/** `HH:MM` on a 12-hour clock, like `4:00 am`. */
export function dayEndLabel(dayEnd: string): string {
  return clockTime(instantOf(2000, 1, 1, dayEnd, 'UTC'), 'UTC');
}

/** `4:00 am IST`, plus ` (Tue 8 Dec)` when that isn't today in the zone. */
export function lockTimeLabel(at: number, now: number, timeZone: string): string {
  const time = `${clockTime(at, timeZone)} ${zoneName(at, timeZone)}`;
  const day = (ms: number) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }).format(ms);
  const date = day(at);
  return date === day(now) ? time : `${time} (${date.replace(',', '')})`;
}
