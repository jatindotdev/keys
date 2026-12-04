import { useEffect } from 'react';
import { toast } from 'sonner';
import { useRegisterSW } from 'virtual:pwa-register/react';

import { useSession } from '@/vault/react';

/** How often an open tab asks the server for a newer Keys. */
const UPDATE_CHECK_MS = 30 * 60 * 1000;

/**
 * Keeps the installed app current. It's mounted at the root, so it runs on every
 * screen: while the vault is locked (or not set up) a new version installs at
 * once, since nothing is in progress; while it's open, a toast offers the reload
 * so an edit is never cut off. It also checks for a new version when the tab
 * comes back into focus and every half hour, not only on a fresh load.
 */
export function UpdatePrompt() {
  const { snapshot } = useSession();
  const unlocked = snapshot.status.kind === 'unlocked';
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => void registration.update();
      setInterval(check, UPDATE_CHECK_MS);
      window.addEventListener('focus', check);
    },
  });

  useEffect(() => {
    if (!needRefresh) return;
    if (!unlocked) {
      void updateServiceWorker(true);
      return;
    }
    toast('A new version of Keys is ready', {
      id: 'keys-update',
      duration: Infinity,
      action: { label: 'Reload', onClick: () => void updateServiceWorker(true) },
    });
  }, [needRefresh, unlocked, updateServiceWorker]);
  return null;
}
