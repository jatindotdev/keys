import { FingerPrintIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';

export type BadgeState = 'idle' | 'waiting' | 'failed';

const LABELS: Record<BadgeState, string> = {
  idle: 'Passkey',
  waiting: 'Passkey, waiting',
  failed: 'Passkey, not accepted',
};

/**
 * The passkey badge on the lock screen's icon, Arca's `TouchIDBadge` for the web. While the
 * prompt is up, a ring spreads from its edge and fades, over and over (a still ring with
 * Reduce Motion). After a failed or closed prompt its edge turns the danger colour. It never
 * shakes.
 */
export function PasskeyBadge({ state, hidden }: { state: BadgeState; hidden: boolean }) {
  return (
    <span
      className="lock-badge"
      data-state={state}
      data-hidden={hidden ? '' : undefined}
      role="img"
      aria-label={LABELS[state]}
      aria-hidden={hidden || undefined}
    >
      <span className="lock-ripple" />
      <HugeiconsIcon icon={FingerPrintIcon} strokeWidth={1.5} aria-hidden />
    </span>
  );
}
