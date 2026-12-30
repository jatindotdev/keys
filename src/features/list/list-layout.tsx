import {
  Add01Icon,
  Clock01Icon,
  Delete02Icon,
  FileExportIcon,
  GitCompareIcon,
  Key01Icon,
  RefreshIcon,
  Search01Icon,
  Upload01Icon,
} from '@hugeicons/core-free-icons';
import { Outlet, useMatchRoute, useNavigate, useSearch } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useMemo, useRef, type ReactNode } from 'react';
import { toast } from 'sonner';

import { exportDotenvFor } from '@/core/env';
import { kindLabel, warningDaysFor } from '@/core/kinds';
import type { Tag as TagModel } from '@/core/model';
import { provider } from '@/core/providers';
import type { Row } from '@/core/select';
import { copySecret } from '@/lib/clipboard';
import { cn } from '@/lib/cn';
import { useIsPhone } from '@/lib/media';
import { Button, IconButton } from '@/ui/button';
import { EmptyState } from '@/ui/empty-state';
import { Icon } from '@/ui/icon';
import { Kbd } from '@/ui/kbd';
import { Menu } from '@/ui/menu';
import { Segmented } from '@/ui/segmented';
import { ENVIRONMENT_LABELS, EnvironmentTag, Tag } from '@/ui/tag';
import { useScrollEdges } from '@/ui/use-scroll-edges';

import { CredentialGlyph } from '../kind-glyph';
import { SyncStatus } from '../shell/sync-status';
import { TagFilterChip } from '../tags/tag-visuals';
import { setUi } from '../ui-state';
import { useReadOnly, useRows, useVault } from '../vault-hooks';
import { ExpiryTag } from './expiry-tag';

/** Rows drawn beyond the visible ones, so fast scrolling never shows a gap. */
const OVERSCAN = 8;

const VIEW_TITLES = {
  all: 'All credentials',
  expiring: 'Expiring soon',
  rotation: 'Rotation due',
  conflicts: 'Edited in two places',
  deleted: 'Recently deleted',
} as const;

const ENV_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'production', label: 'Prod' },
  { value: 'staging', label: 'Staging' },
  { value: 'development', label: 'Dev' },
] as const;

/**
 * The list beside the selected credential on a wide screen; on a phone, the list
 * or the credential, one at a time.
 */
export function ListLayout() {
  const phone = useIsPhone();
  const matchRoute = useMatchRoute();
  const selected = matchRoute({ to: '/c/$id', fuzzy: true });
  const selectedId = selected ? selected.id : undefined;

  if (phone) {
    return selectedId ? <Outlet /> : <CredentialList selectedId={undefined} />;
  }
  return (
    <div className="flex min-h-0 flex-1">
      <CredentialList selectedId={selectedId} />
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <Outlet />
      </div>
    </div>
  );
}

// @action find.search
// @action find.all
// @action find.environment
function CredentialList({ selectedId }: { selectedId: string | undefined }) {
  'use no memo'; // TanStack Virtual returns fresh functions each render; React Compiler must not cache them.
  const vault = useVault();
  const readOnly = useReadOnly();
  const search = useSearch({ from: '/_app/_list' });
  const navigate = useNavigate({ from: '/' });
  const view = search.view ?? 'all';
  const filter = useMemo(
    () => ({
      view,
      tags: search.tags,
      environment: search.env,
      query: search.q,
      warningDays: vault.settings.expiryWarningDays,
    }),
    [view, search.tags, search.env, search.q, vault.settings.expiryWarningDays],
  );
  const rows = useRows(filter);
  const tags = (search.tags ?? []).flatMap((id) => vault.tags.filter((t) => t.id === id));
  const title = tags.length > 0 ? tags.map((t) => t.name).join(' + ') : VIEW_TITLES[view];

  /** The `.env` for the tag filter (and environment), copied like any secret. */
  // @action dotenv.tag
  // @action dotenv.all
  function copyEnv() {
    const out = exportDotenvFor(vault, { tags: search.tags ?? [], environment: search.env });
    if (!out.text) {
      toast.error('Nothing here goes in a .env file.');
      return;
    }
    void copySecret(out.text, '.env', vault.settings.clipboardClearSeconds);
    for (const warning of out.warnings) toast.warning(warning);
  }
  const scroller = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line react/incompatible-library -- this component opts out of React Compiler above
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () =>
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--keys-row-height'),
      ),
    overscan: OVERSCAN,
  });

  function open(id: string) {
    void navigate({ to: '/c/$id', params: { id }, search: (prev) => prev });
  }

  function moveSelection(step: number) {
    if (rows.length === 0) return;
    const current = rows.findIndex((r) => r.id === selectedId);
    const next = rows[Math.min(Math.max(current + step, 0), rows.length - 1)];
    if (next) {
      open(next.id);
      virtualizer.scrollToIndex(rows.indexOf(next));
    }
  }

  return (
    <section
      aria-label={title}
      className="flex min-h-0 w-(--keys-list-width) shrink-0 flex-col border-r border-hairline max-md:w-full max-md:border-r-0"
    >
      <header className="flex flex-col gap-2.5 px-4 pt-4 pb-3 max-md:pt-[max(env(safe-area-inset-top),var(--space-l))]">
        <div className="flex items-center justify-between gap-2">
          <h1 className="truncate text-page font-semibold text-primary">{title}</h1>
          <Menu
            trigger={<IconButton icon={Add01Icon} label="Add" shortcut={<Kbd>N</Kbd>} />}
            actions={[
              {
                label: 'New credential',
                disabled: readOnly,
                icon: Add01Icon,
                shortcut: 'N',
                onSelect: () => setUi({ editor: { mode: 'new' } }),
              },
              {
                label: 'Import files',
                disabled: readOnly,
                icon: Upload01Icon,
                onSelect: () => void navigate({ to: '/import' }),
              },
              ...(tags.length > 0
                ? [
                    null,
                    {
                      label: search.env
                        ? `Copy .env for ${ENVIRONMENT_LABELS[search.env]}`
                        : 'Copy .env',
                      icon: FileExportIcon,
                      onSelect: copyEnv,
                    },
                  ]
                : []),
            ]}
          />
        </div>
        <label className="flex h-(--size-field-search-height) items-center gap-2 rounded-control bg-track px-2.5 text-secondary focus-within:outline-(length:--border-focus-ring) focus-within:outline-focus max-md:h-10">
          <Icon icon={Search01Icon} size="row" />
          <input
            id="list-search"
            type="search"
            value={search.q ?? ''}
            onChange={(e) => {
              const q = e.currentTarget.value;
              void navigate({ search: (prev) => ({ ...prev, q: q || undefined }), replace: true });
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                moveSelection(1);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                moveSelection(-1);
              }
            }}
            placeholder="Search"
            aria-label="Search credentials"
            className="min-w-0 flex-1 bg-transparent text-body text-primary outline-none placeholder:text-secondary"
          />
          <Kbd>/</Kbd>
        </label>
        <SyncStatus problemsOnly className="mt-0 px-0 md:hidden" />
        <Segmented
          label="Environment"
          value={search.env ?? 'all'}
          onChange={(value) =>
            void navigate({
              search: (prev) => ({ ...prev, env: value === 'all' ? undefined : value }),
              replace: true,
            })
          }
          options={ENV_FILTERS}
          className="self-start"
        />
        {vault.tags.length > 0 && (
          <PhoneTagFilter
            tags={vault.tags}
            selected={search.tags ?? []}
            onChange={(next) =>
              void navigate({
                search: (prev) => ({ ...prev, tags: next.length > 0 ? next : undefined }),
                replace: true,
              })
            }
          />
        )}
      </header>

      {rows.length === 0 ? (
        <ListEmpty view={view} filtered={Boolean(search.q || search.env || search.tags)} />
      ) : (
        <div
          ref={scroller}
          role="listbox"
          aria-label={title}
          tabIndex={0}
          onKeyDown={(e) => {
            // Plain keys only: ⌘K opens the palette and must not also move the selection.
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === 'ArrowDown' || e.key === 'j') {
              e.preventDefault();
              moveSelection(1);
            } else if (e.key === 'ArrowUp' || e.key === 'k') {
              e.preventDefault();
              moveSelection(-1);
            }
          }}
          className="group/list min-h-0 flex-1 overflow-y-auto px-2 pb-3 outline-none"
        >
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              return (
                <div
                  key={row.id}
                  className="absolute inset-x-0 top-0"
                  style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                >
                  <CredentialRow
                    row={row}
                    selected={row.id === selectedId}
                    onOpen={() => open(row.id)}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * The phone's tag filter (no sidebar there): a row of chips that scrolls sideways. A tap
 * adds or removes a tag, so several combine as on the desktop with ⌘ click. Each chip is drawn
 * like the rows' labels, at a small control's height, inside a button that is the touch target
 * (`.touch-frame`): a target tall, reaching `--keys-phone-chip-pad` past each side so neighbours'
 * targets meet without overlapping, and mostly below the chip so it sits close under the
 * environment filter without touching its target. The row takes the header's bottom padding
 * (`-mb-3`): the target's own space under the chip is the gap to the first row. Long names truncate, and an edge fades while
 * there's more to scroll that way (`.scroll-fade-x`).
 */
function PhoneTagFilter({
  tags,
  selected,
  onChange,
}: {
  tags: readonly TagModel[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const row = useScrollEdges();
  return (
    <div
      ref={row}
      role="group"
      aria-label="Filter by tag"
      className="scroll-fade-x -mx-4 -mt-(--keys-phone-chip-tuck) -mb-3 flex overflow-x-auto overscroll-x-contain px-[calc(var(--space-l)-var(--keys-phone-chip-pad))] [scrollbar-width:none] md:hidden"
    >
      {tags.map((tag) => {
        const on = selected.includes(tag.id);
        return (
          <button
            key={tag.id}
            type="button"
            aria-pressed={on}
            title={tag.name}
            onClick={() =>
              onChange(on ? selected.filter((id) => id !== tag.id) : [...selected, tag.id])
            }
            className="touch-frame flex h-(--size-touch-target) max-w-[calc(var(--keys-phone-tag-max)+2*var(--keys-phone-chip-pad))] min-w-(--size-touch-target) shrink-0 items-start justify-center px-(--keys-phone-chip-pad) pt-(--keys-phone-chip-reach-top)"
          >
            <TagFilterChip tag={tag} selected={on} />
          </button>
        );
      })}
    </div>
  );
}

function CredentialRow({
  row,
  selected,
  onOpen,
}: {
  row: Row;
  selected: boolean;
  onOpen: () => void;
}) {
  const vault = useVault();
  const { current } = row;
  const providerName = current.provider ? provider(current.provider)?.name : undefined;
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen();
      }}
      className={cn(
        'flex h-full cursor-default items-center gap-3 rounded-menu px-2.5',
        selected ? 'bg-highlight' : 'hover:bg-card active:bg-track',
        // The list keeps focus while arrows move the selection, so the current row carries the ring.
        selected &&
          'group-focus-visible/list:outline-(length:--border-focus-ring) group-focus-visible/list:outline-focus group-focus-visible/list:-outline-offset-(length:--border-focus-ring)',
      )}
    >
      <CredentialGlyph version={current} customKinds={vault.customKinds} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body font-medium text-primary" title={current.name}>
          {current.name}
        </span>
        <span className="truncate text-caption text-secondary">
          {[providerName, kindLabel(current.kind, vault.customKinds)].filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {row.conflict && <Tag tone="warning">Two edits</Tag>}
        <ExpiryTag
          days={row.expiresInDays}
          warningDays={warningDaysFor(
            current.kind,
            vault.settings.expiryWarningDays,
            vault.customKinds,
          )}
          compact
        />
        {current.environment && <EnvironmentTag environment={current.environment} compact />}
      </div>
    </div>
  );
}

function ListEmpty({
  view,
  filtered,
}: {
  view: keyof typeof VIEW_TITLES;
  filtered: boolean;
}): ReactNode {
  const navigate = useNavigate();
  const readOnly = useReadOnly();
  if (filtered) {
    return (
      <EmptyState icon={Search01Icon} title="No matches">
        Try fewer words or another filter.
      </EmptyState>
    );
  }
  switch (view) {
    case 'expiring':
      return (
        <EmptyState icon={Clock01Icon} title="Nothing expiring soon">
          Dates read from certificates and tokens show up here.
        </EmptyState>
      );
    case 'rotation':
      return (
        <EmptyState icon={RefreshIcon} title="Nothing due">
          Set a rotation reminder on a credential to see it here.
        </EmptyState>
      );
    case 'conflicts':
      return <EmptyState icon={GitCompareIcon} title="No conflicts" />;
    case 'deleted':
      return (
        <EmptyState icon={Delete02Icon} title="Nothing deleted">
          Deleted credentials stay here, with their history.
        </EmptyState>
      );
    default:
      return (
        <EmptyState
          icon={Key01Icon}
          title="Your vault is empty"
          action={
            <div className="flex gap-2">
              <Button
                variant="primary"
                disabled={readOnly}
                icon={Upload01Icon}
                onClick={() => void navigate({ to: '/import' })}
              >
                Import files
              </Button>
              <Button
                icon={Add01Icon}
                disabled={readOnly}
                onClick={() => setUi({ editor: { mode: 'new' } })}
              >
                Add one
              </Button>
            </div>
          }
        >
          Drop your credential files in. Keys recognises keys, certificates, keystores and tokens.
        </EmptyState>
      );
  }
}
