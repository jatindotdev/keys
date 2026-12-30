import { Alert02Icon } from '@hugeicons/core-free-icons';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';

import { Button } from '@/ui/button';
import { EmptyState } from '@/ui/empty-state';
import { useSession } from '@/vault/react';
import type { SessionStatus } from '@/vault/types';

import {
  closeRecoveryChange,
  openRecoveryChange,
  takeReturning,
  useRecoveryChange,
} from './recovery-change';
import { endingOfChecking } from './recovery-ending';
import { ReplaceRecovery } from './replace-recovery';
import { Setup } from './setup';
import { useSetupHeld } from './setup-hold';
import { Unlock } from './unlock';

/**
 * Shows what the vault's state calls for. Nothing of the vault renders until it's
 * unlocked; locking swaps straight back to the unlock screen.
 *
 * Unlocking plays the opening (proposal A on the Keys board): the lock screen stays on top for
 * its fade, inert, while the vault fades and scales in under it. The vault always renders in
 * the same place in the tree, inside the same wrapper, so ending the opening never remounts it,
 * and the lock screen keeps its place too, so it fades out as it was (recovery mode included).
 */
export function Gate({ children }: { children: ReactNode }) {
  const { session, snapshot } = useSession();
  const { history } = useRouter();
  const { status } = snapshot;
  const setupHeld = useSetupHeld();
  const [lastKind, setLastKind] = useState(status.kind);
  const [lastLocked, setLastLocked] = useState<LockedStatus>();
  const [opening, setOpening] = useState(false);

  if (status.kind !== lastKind) {
    setLastKind(status.kind);
    setOpening(lastKind === 'locked' && status.kind === 'unlocked' && !setupHeld);
  }
  if (status.kind === 'locked' && status !== lastLocked) setLastLocked(status);

  const unlocked = !setupHeld && status.kind === 'unlocked';
  const recoveryChange = useRecoveryChange();

  // A lock ends it: the vault opens on its own page, with nothing to put focus back on. Then
  // it says what came of the new key, which the person may have saved by now.
  useEffect(() => {
    if (!unlocked) {
      closeRecoveryChange(history);
      takeReturning();
      return undefined;
    }
    let isStale = false;
    async function sayWhatBecame() {
      const outcome = await session.checkRecovery();
      if (outcome && !isStale) openRecoveryChange(endingOfChecking(outcome), history);
    }
    // Fails when Keys locks again meanwhile. The next unlock says it.
    sayWhatBecame().catch(() => undefined);
    return () => {
      isStale = true;
    };
  }, [unlocked, session, history]);

  return (
    <>
      {unlocked && (
        <div
          className={opening ? 'vault-opening' : undefined}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setOpening(false);
          }}
        >
          {recoveryChange ? <ReplaceRecovery change={recoveryChange} /> : children}
        </div>
      )}
      {(!unlocked || (opening && lastLocked)) && (
        <Screen
          status={unlocked && lastLocked ? lastLocked : status}
          leaving={unlocked}
          setupHeld={setupHeld}
          // A full load, so an expired Cloudflare Access session signs in again.
          onRetry={() => window.location.reload()}
        />
      )}
    </>
  );
}

type LockedStatus = Extract<SessionStatus, { kind: 'locked' }>;

/** Everything but the vault. `leaving` is the lock screen fading over the opening vault. */
function Screen({
  status,
  leaving,
  setupHeld,
  onRetry,
}: {
  status: SessionStatus;
  leaving: boolean;
  setupHeld: boolean;
  onRetry: () => void;
}) {
  if (setupHeld) return <Setup />;
  switch (status.kind) {
    case 'loading':
      // Only the page ground while the vault's state loads (usually a blink). An interim
      // wordmark here sat in another place than the lock screen's, so it flickered and jumped.
      return <main aria-busy className="min-h-dvh" />;
    case 'empty':
      return <Setup />;
    case 'locked':
      return (
        <Unlock
          passkeys={status.passkeys}
          hasRecovery={status.hasRecovery}
          question={status.question}
          leaving={leaving}
        />
      );
    case 'unavailable':
      return (
        <main className="flex min-h-dvh">
          <EmptyState
            icon={Alert02Icon}
            title="Keys can’t reach your vault"
            action={
              <Button variant="primary" onClick={onRetry}>
                Try again
              </Button>
            }
          >
            {status.message}
          </EmptyState>
        </main>
      );
    default:
      return null;
  }
}
