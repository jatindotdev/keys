import { Alert02Icon } from '@hugeicons/core-free-icons';
import type { ReactNode } from 'react';

import { Button } from '@/ui/button';
import { EmptyState } from '@/ui/empty-state';
import { useSession } from '@/vault/react';

import { Setup } from './setup';
import { useSetupHeld } from './setup-hold';
import { Unlock } from './unlock';

/**
 * Shows what the vault's state calls for. Nothing of the vault renders until it's
 * unlocked; locking swaps straight back to the unlock screen.
 */
export function Gate({ children }: { children: ReactNode }) {
  const { snapshot, session } = useSession();
  const { status } = snapshot;
  const setupHeld = useSetupHeld();
  if (setupHeld) return <Setup />;
  switch (status.kind) {
    case 'loading':
      // Only the page ground while the vault's state loads (usually a blink). An interim
      // wordmark here sat in another place than the lock screen's, so it flickered and jumped.
      return <main aria-busy className="min-h-dvh" />;
    case 'empty':
      return <Setup />;
    case 'locked':
      return <Unlock passkeys={status.passkeys} hasRecovery={status.hasRecovery} />;
    case 'unavailable':
      return (
        <main className="flex min-h-dvh">
          <EmptyState
            icon={Alert02Icon}
            title="Keys can’t reach your vault"
            action={
              <Button variant="primary" onClick={() => void session.refresh()}>
                Try again
              </Button>
            }
          >
            {status.message}
          </EmptyState>
        </main>
      );
    default:
      return children;
  }
}
