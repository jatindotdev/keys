import { CloudIcon, WifiDisconnected01Icon, Alert02Icon } from '@hugeicons/core-free-icons';

import { cn } from '@/lib/cn';
import { Icon } from '@/ui/icon';
import { useSession } from '@/vault/react';

/** Seconds and minutes for "Saved 2 min ago". */
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;

function ago(iso: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / MS_PER_SECOND / SECONDS_PER_MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < SECONDS_PER_MINUTE) return `${minutes} min ago`;
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** Where saving stands: saved, saving, offline, or a failure. Announced politely. */
export function SyncStatus({
  className,
  problemsOnly,
}: {
  className?: string;
  problemsOnly?: boolean;
}) {
  const { snapshot } = useSession();
  const { sync } = snapshot;
  if (problemsOnly && sync.kind !== 'offline' && sync.kind !== 'error') return null;
  const text =
    sync.kind === 'saving'
      ? 'Saving…'
      : sync.kind === 'offline'
        ? // The device may be online while Keys' server can't be reached; say which.
          navigator.onLine
          ? 'Can’t reach Keys. Reading only.'
          : 'Offline. Reading only.'
        : sync.kind === 'error'
          ? sync.message
          : sync.savedAt
            ? `Saved ${ago(sync.savedAt)}`
            : 'Up to date';
  const icon =
    sync.kind === 'offline'
      ? WifiDisconnected01Icon
      : sync.kind === 'error'
        ? Alert02Icon
        : CloudIcon;
  return (
    <p
      role="status"
      aria-live="polite"
      className={cn(
        'mt-2 flex items-center gap-1.5 px-2.5 text-caption',
        sync.kind === 'error'
          ? 'text-danger'
          : sync.kind === 'offline'
            ? 'text-warning-text'
            : 'text-secondary',
        className,
      )}
    >
      <Icon icon={icon} size="row" />
      <span className={cn('truncate', sync.kind === 'saving' && 'animate-pulse')}>{text}</span>
    </p>
  );
}
