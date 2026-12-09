import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { useRegisterSW } from 'virtual:pwa-register/react';

import { carryAutoPromptToNextLoad } from '@/features/gate/auto-prompt';
import { useSession } from '@/vault/react';

import { pageEntrySrc, runsPrecachedShell, updateAction } from './update-policy';

/** How often an open tab asks the server for a newer Keys. */
const UPDATE_CHECK_MS = 30 * 60 * 1000;

/** Resolves once the registration's active worker has finished activating. */
function activated(registration: ServiceWorkerRegistration | undefined) {
  const worker = registration?.active;
  if (!worker || worker.state === 'activated') return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      if (worker.state !== 'activated' && worker.state !== 'redundant') return;
      worker.removeEventListener('statechange', done);
      resolve();
    };
    worker.addEventListener('statechange', done);
  });
}

/**
 * Keeps the installed app current. It's mounted at the root, so it runs on every
 * screen: while the vault is locked (or not set up) a new version installs at
 * once, since nothing is in progress; while it's open, a toast offers the reload
 * so an edit is never cut off. It checks for a new version on every load, when the
 * tab comes back, when the device comes online, and every half hour. While locked,
 * a failed check reloads the page so an expired Access session signs in again.
 *
 * Once the new worker takes over, the page reloads only if it still runs the old
 * code: pages load from the network first, so after a normal reload it usually
 * runs the new version already.
 */
// @action update
export function UpdatePrompt() {
  const { snapshot } = useSession();
  const unlocked = snapshot.status.kind === 'unlocked';
  const unlockedRef = useRef(unlocked);
  useEffect(() => {
    unlockedRef.current = unlocked;
  }, [unlocked]);
  /** Forgets the pending update and hides its toast; set once the hook gives the setter. */
  const clearPending = useRef<() => void>(() => undefined);
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () =>
        void registration.update().catch(() => {
          // The check fails when the Cloudflare Access session has expired (sw.js is
          // redirected to the login). A reload goes through Access and signs in
          // again; it's safe only while nothing is open, and pointless offline.
          if (!unlockedRef.current && navigator.onLine) {
            carryAutoPromptToNextLoad();
            window.location.reload();
          }
        });
      setInterval(check, UPDATE_CHECK_MS);
      window.addEventListener('focus', check);
      window.addEventListener('online', check);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
    },
    async onNeedReload() {
      try {
        const registration = await navigator.serviceWorker.getRegistration();
        await activated(registration);
        if (await runsPrecachedShell(pageEntrySrc(document), window.caches)) {
          // The page already runs the new code: nothing is left to apply or offer.
          clearPending.current();
          return;
        }
      } catch {
        // Unsure which version is running: reload to be safe.
      }
      carryAutoPromptToNextLoad();
      window.location.reload();
    },
  });

  useEffect(() => {
    clearPending.current = () => {
      toast.dismiss('keys-update');
      setNeedRefresh(false);
    };
  }, [setNeedRefresh]);

  useEffect(() => {
    if (!needRefresh) return;
    if (updateAction(unlocked) === 'apply') {
      toast.dismiss('keys-update');
      carryAutoPromptToNextLoad();
      void updateServiceWorker(true);
      setNeedRefresh(false);
      return;
    }
    toast('A new version of Keys is ready', {
      id: 'keys-update',
      duration: Infinity,
      action: {
        label: 'Reload',
        onClick: () => {
          // The person's own reload, mid-use: let the next load prompt.
          carryAutoPromptToNextLoad(true);
          void updateServiceWorker(true);
        },
      },
    });
  }, [needRefresh, setNeedRefresh, unlocked, updateServiceWorker]);
  return null;
}
