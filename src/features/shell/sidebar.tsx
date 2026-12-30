import {
  Add01Icon,
  Alert02Icon,
  Clock01Icon,
  Delete02Icon,
  GitCompareIcon,
  Key01Icon,
  LockIcon,
  RefreshIcon,
  Settings01Icon,
  Upload01Icon,
} from '@hugeicons/core-free-icons';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import type { MouseEvent, ReactNode } from 'react';

import { currentVersion } from '@/core/merge';
import type { View } from '@/core/select';
import { tagCounts } from '@/core/tags';
import { cn } from '@/lib/cn';
import { MOD_KEY } from '@/lib/media';
import { IconButton } from '@/ui/button';
import { Icon, type IconSvgElement } from '@/ui/icon';
import { useSession } from '@/vault/react';

import { Wordmark } from '../gate/wordmark';
import { TagMark } from '../tags/tag-visuals';
import { setUi } from '../ui-state';
import { useAttention, useReadOnly, useRecoveryNotice, useVault } from '../vault-hooks';
import { SyncStatus } from './sync-status';

function NavRow({
  icon,
  dot,
  label,
  count,
  tone,
  active,
  to,
  search,
  onClick,
  title,
}: {
  icon?: IconSvgElement;
  dot?: ReactNode;
  label: string;
  count?: number;
  tone?: 'warning' | 'danger';
  active: boolean;
  to: '/' | '/settings' | '/import';
  search?: Record<string, string | string[] | undefined>;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  title?: string;
}) {
  return (
    <Link
      to={to}
      search={search}
      onClick={onClick}
      title={title}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group flex h-(--size-main-window-sidebar-row-height) items-center gap-2.5 rounded-menu-row px-2.5 text-body',
        // The ring sits inside the row: the sidebar scrolls, and an outside ring would be clipped.
        'focus-visible:-outline-offset-(length:--border-focus-ring)',
        'transition-colors duration-(--motion-duration-hover)',
        active
          ? 'bg-highlight font-medium text-primary'
          : 'text-primary hover:bg-card active:bg-track',
      )}
    >
      {icon && (
        <span className={cn(active ? 'text-primary' : 'text-secondary')}>
          <Icon icon={icon} size="sidebar" />
        </span>
      )}
      {dot}
      <span className="flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 && (
        <span
          className={cn(
            'tabular text-caption',
            tone === 'danger'
              ? 'font-semibold text-danger'
              : tone === 'warning'
                ? 'font-semibold text-warning-text'
                : 'text-secondary',
          )}
        >
          {count}
        </span>
      )}
    </Link>
  );
}

function Group({
  label,
  action,
  children,
}: {
  label: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-px">
      <div className="flex h-7 items-center justify-between px-2.5">
        <h2 className="text-(length:--type-group-label-size) font-medium text-secondary">
          {label}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** The desktop sidebar: views, tags, and the vault's own actions. */
// @action tag.list
// @action find.expiring
// @action find.rotation
// @action find.conflicts
// @action find.deleted
export function Sidebar() {
  const vault = useVault();
  const readOnly = useReadOnly();
  const { session } = useSession();
  const attentionCounts = useAttention();
  const recoveryNotice = useRecoveryNotice();
  const location = useRouterState({ select: (s) => s.location });
  const navigate = useNavigate();
  const search = location.search as { view?: View; tags?: string[] };
  const onList = location.pathname === '/' || location.pathname.startsWith('/c/');
  const view = search.view ?? 'all';
  const selectedTags = onList ? (search.tags ?? []) : [];
  const isView = (v: View) => onList && selectedTags.length === 0 && view === v;
  const total = Object.values(vault.credentials)
    .map(currentVersion)
    .filter((v) => !v.deleted).length;
  const counts = tagCounts(vault);

  /**
   * ⌘ or Ctrl click adds the tag to the filter (or takes it off), so the list shows
   * credentials carrying every selected tag. A plain click shows that tag alone.
   */
  function combine(event: MouseEvent<HTMLAnchorElement>, id: string) {
    if (!(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    const next = selectedTags.includes(id)
      ? selectedTags.filter((t) => t !== id)
      : [...selectedTags, id];
    void navigate({ to: '/', search: next.length > 0 ? { tags: next } : {} });
  }

  return (
    <nav
      aria-label="Vault"
      className="flex h-full w-(--keys-sidebar-width) shrink-0 flex-col gap-4 border-r border-hairline bg-card px-2 pt-4 pb-3"
    >
      <div className="flex items-center justify-between px-2.5">
        <Wordmark className="text-panel" />
        <IconButton
          icon={LockIcon}
          label="Lock"
          shortcut={`${MOD_KEY}⇧L`}
          onClick={() => session.lock()}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <Group label="Vault">
          <NavRow
            icon={Key01Icon}
            label="All credentials"
            count={total}
            active={isView('all')}
            to="/"
            search={{}}
          />
          <NavRow
            icon={Clock01Icon}
            label="Expiring soon"
            count={attentionCounts.expiring + attentionCounts.expired}
            tone={
              attentionCounts.expired > 0
                ? 'danger'
                : attentionCounts.expiring > 0
                  ? 'warning'
                  : undefined
            }
            active={isView('expiring')}
            to="/"
            search={{ view: 'expiring' }}
          />
          <NavRow
            icon={RefreshIcon}
            label="Rotation due"
            count={attentionCounts.rotation}
            tone={attentionCounts.rotation > 0 ? 'warning' : undefined}
            active={isView('rotation')}
            to="/"
            search={{ view: 'rotation' }}
          />
          {attentionCounts.conflicts > 0 && (
            <NavRow
              icon={GitCompareIcon}
              label="Edited in two places"
              count={attentionCounts.conflicts}
              tone="warning"
              active={isView('conflicts')}
              to="/"
              search={{ view: 'conflicts' }}
            />
          )}
          <NavRow
            icon={Delete02Icon}
            label="Recently deleted"
            active={isView('deleted')}
            to="/"
            search={{ view: 'deleted' }}
          />
        </Group>

        <Group
          label="Tags"
          action={
            <IconButton
              icon={Add01Icon}
              label="New tag"
              disabled={readOnly}
              onClick={() => setUi({ tagSheet: { mode: 'new' } })}
            />
          }
        >
          {vault.tags.length === 0 && (
            <p className="px-2.5 py-1 text-callout text-secondary">
              Group credentials by app, client or anything else.
            </p>
          )}
          {vault.tags.map((tag) => (
            <NavRow
              key={tag.id}
              dot={<TagMark tag={tag} size="sidebar" />}
              label={tag.name}
              title={`${tag.name}. ${MOD_KEY} click to combine.`}
              count={counts.get(tag.id)}
              active={selectedTags.includes(tag.id)}
              to="/"
              search={{ tags: [tag.id] }}
              onClick={(event) => combine(event, tag.id)}
            />
          ))}
        </Group>
      </div>

      <div className="flex flex-col gap-px">
        <NavRow
          icon={Upload01Icon}
          label="Import"
          active={location.pathname === '/import'}
          to="/import"
        />
        <NavRow
          icon={Settings01Icon}
          label="Settings"
          active={location.pathname === '/settings'}
          to="/settings"
        />
        {attentionCounts.expired > 0 && (
          <p className="mt-2 flex items-center gap-1.5 px-2.5 text-callout text-danger">
            <Icon icon={Alert02Icon} size="row" />
            {attentionCounts.expired === 1
              ? '1 credential has expired'
              : `${attentionCounts.expired} credentials have expired`}
          </p>
        )}
        {recoveryNotice && (
          <Link
            to="/settings"
            className="mt-2 flex items-center gap-1.5 rounded-menu-row px-2.5 text-callout text-warning-text hover:underline"
          >
            <Icon icon={Alert02Icon} size="row" />
            {recoveryNotice}
          </Link>
        )}
        <SyncStatus />
      </div>
    </nav>
  );
}
