import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';

import { useSession } from '@/vault/react';

import { getUi, setUi } from '../ui-state';

function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}

/**
 * The app's keyboard shortcuts. ⌘K and ⌘⇧L work everywhere; single keys only when
 * not typing. Nothing here animates.
 */
export function useShortcuts() {
  const { session } = useSession();
  const navigate = useNavigate();
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === 'k') {
        event.preventDefault();
        setUi({ palette: !getUi().palette });
      } else if (mod && event.shiftKey && key === 'l') {
        event.preventDefault();
        // @action lock
        session.lock();
      } else if (
        !mod &&
        !event.altKey &&
        !typing(event.target) &&
        !getUi().palette &&
        !getUi().editor
      ) {
        if (key === 'n' && !session.getSnapshot().readOnly) {
          event.preventDefault();
          setUi({ editor: { mode: 'new', instant: true } });
        } else if (key === '/') {
          event.preventDefault();
          document.getElementById('list-search')?.focus();
        } else if (key === ',') {
          event.preventDefault();
          void navigate({ to: '/settings' });
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session, navigate]);
}
