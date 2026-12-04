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
import { Link, useRouterState } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { currentVersion } from '@/core/merge';
import type { View } from '@/core/select';
import { cn } from '@/lib/cn';
import { MOD_KEY } from '@/lib/media';
import { IconButton } from '@/ui/button';
import { Icon, type IconSvgElement } from '@/ui/icon';
import { ProjectDot } from '@/ui/tag';
import { useSession } from '@/vault/react';

import { Wordmark } from '../gate/wordmark';
import { setUi } from '../ui-state';
import { useAttention, useVault } from '../vault-hooks';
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
}: {
  icon?: IconSvgElement;
  dot?: ReactNode;
  label: string;
  count?: number;
  tone?: 'warning' | 'danger';
  active: boolean;
  to: '/' | '/settings' | '/import';
  search?: Record<string, string | undefined>;
}) {
  return (
    <Link
      to={to}
      search={search}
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

/** The desktop sidebar: views, projects, and the vault's own actions. */
export function Sidebar() {
  const vault = useVault();
  const { session } = useSession();
  const counts = useAttention();
  const location = useRouterState({ select: (s) => s.location });
  const search = location.search as { view?: View; project?: string };
  const onList = location.pathname === '/' || location.pathname.startsWith('/c/');
  const view = search.view ?? 'all';
  const isView = (v: View) => onList && !search.project && view === v;
  const live = Object.values(vault.credentials)
    .map(currentVersion)
    .filter((v) => !v.deleted);
  const total = live.length;
  const projectCounts = new Map<string, number>();
  for (const version of live) {
    if (version.project)
      projectCounts.set(version.project, (projectCounts.get(version.project) ?? 0) + 1);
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
            count={counts.expiring + counts.expired}
            tone={counts.expired > 0 ? 'danger' : counts.expiring > 0 ? 'warning' : undefined}
            active={isView('expiring')}
            to="/"
            search={{ view: 'expiring' }}
          />
          <NavRow
            icon={RefreshIcon}
            label="Rotation due"
            count={counts.rotation}
            tone={counts.rotation > 0 ? 'warning' : undefined}
            active={isView('rotation')}
            to="/"
            search={{ view: 'rotation' }}
          />
          {counts.conflicts > 0 && (
            <NavRow
              icon={GitCompareIcon}
              label="Edited in two places"
              count={counts.conflicts}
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
          label="Projects"
          action={
            <IconButton
              icon={Add01Icon}
              label="New project"
              onClick={() => setUi({ newProject: true })}
            />
          }
        >
          {vault.projects.length === 0 && (
            <p className="px-2.5 py-1 text-callout text-secondary">
              Group credentials by app or service.
            </p>
          )}
          {vault.projects.map((project) => (
            <NavRow
              key={project.id}
              dot={<ProjectDot hue={project.hue} className="mx-1" />}
              label={project.name}
              count={projectCounts.get(project.id)}
              active={onList && search.project === project.id}
              to="/"
              search={{ project: project.id }}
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
        {counts.expired > 0 && (
          <p className="mt-2 flex items-center gap-1.5 px-2.5 text-callout text-danger">
            <Icon icon={Alert02Icon} size="row" />
            {counts.expired === 1
              ? '1 credential has expired'
              : `${counts.expired} credentials have expired`}
          </p>
        )}
        <SyncStatus />
      </div>
    </nav>
  );
}
