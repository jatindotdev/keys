import { Clock01Icon, Key01Icon, Search01Icon, Settings01Icon } from '@hugeicons/core-free-icons';
import { Link, useRouterState } from '@tanstack/react-router';

import { cn } from '@/lib/cn';
import { Icon } from '@/ui/icon';

import { setUi } from '../ui-state';
import { useAttention, useRecoveryNotice } from '../vault-hooks';

const BADGE =
  'absolute top-1.5 left-[calc(50%+var(--space-xs))] min-w-4 rounded-pill bg-warning-fill px-1 text-center text-micro font-semibold text-warning-text tabular';
const TAB =
  'pressable flex flex-1 flex-col items-center justify-center gap-0.5 text-micro font-medium';

function tab(active: boolean) {
  return cn(TAB, active ? 'text-action' : 'text-secondary');
}

/** The phone's bottom bar: the vault, what needs attention, search, settings. */
export function PhoneTabs() {
  const location = useRouterState({ select: (s) => s.location });
  const view = (location.search as { view?: string }).view;
  const counts = useAttention();
  const recoveryNotice = useRecoveryNotice();
  // A credential's page belongs to the list it was opened from.
  const inList = location.pathname === '/' || location.pathname.startsWith('/c/');
  const attention = counts.expired + counts.expiring + counts.rotation;
  return (
    <nav
      aria-label="Vault"
      className="fixed inset-x-0 bottom-0 z-30 flex h-[calc(var(--keys-phone-tabbar)+env(safe-area-inset-bottom))] border-t border-hairline bg-base/90 pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] backdrop-blur-xl solid:bg-base solid:backdrop-blur-none md:hidden"
    >
      <Link to="/" search={{}} className={tab(inList && view !== 'expiring')}>
        <Icon icon={Key01Icon} size="sidebar" />
        Vault
      </Link>
      <Link
        to="/"
        search={{ view: 'expiring' }}
        className={cn(tab(inList && view === 'expiring'), 'relative')}
      >
        <Icon icon={Clock01Icon} size="sidebar" />
        Expiring
        {attention > 0 && <span className={BADGE}>{attention}</span>}
      </Link>
      <button type="button" className={tab(false)} onClick={() => setUi({ palette: true })}>
        <Icon icon={Search01Icon} size="sidebar" />
        Search
      </button>
      <Link to="/settings" className={cn(tab(location.pathname === '/settings'), 'relative')}>
        <Icon icon={Settings01Icon} size="sidebar" />
        Settings
        {recoveryNotice && (
          <span className={BADGE}>
            <span aria-hidden>1</span>
            <span className="sr-only">{recoveryNotice}</span>
          </span>
        )}
      </Link>
    </nav>
  );
}
