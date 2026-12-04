/** Bytes in a kibibyte, for file sizes. */
const KIB = 1024;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function formatBytes(bytes: number): string {
  if (bytes < KIB) return `${bytes} B`;
  if (bytes < KIB * KIB) return `${(bytes / KIB).toFixed(1)} KB`;
  return `${(bytes / KIB / KIB).toFixed(1)} MB`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** Local midnight of a time, as a UTC timestamp so days are always 24 hours apart. */
function startOfDay(time: number): number {
  const d = new Date(time);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Calendar days from `now` to `iso` in the local time zone: 0 for any time today,
 * -1 for any time yesterday. Dividing raw milliseconds instead would call an edit
 * made a minute ago "yesterday".
 */
export function calendarDaysFrom(now: number, iso: string): number {
  return Math.round((startOfDay(Date.parse(iso)) - startOfDay(now)) / MS_PER_DAY);
}

/** "in 12 days", "today", "40 days ago". */
export function relativeDays(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
