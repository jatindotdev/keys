import { Dialog } from '@base-ui/react/dialog';
import {
  Add01Icon,
  Clock01Icon,
  Copy01Icon,
  LockIcon,
  RefreshIcon,
  Search01Icon,
  Settings01Icon,
  Upload01Icon,
} from '@hugeicons/core-free-icons';
import { useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';

import { kind, kindLabel } from '@/core/kinds';
import { currentVersion } from '@/core/merge';
import { tagsOf } from '@/core/select';
import { copySecret } from '@/lib/clipboard';
import { cn } from '@/lib/cn';
import { MOD_KEY } from '@/lib/media';
import { Icon, type IconSvgElement } from '@/ui/icon';
import { Kbd } from '@/ui/kbd';
import { EnvironmentTag } from '@/ui/tag';
import { useSession } from '@/vault/react';

import { CredentialGlyph } from '../kind-glyph';
import { TagTile } from '../tags/tag-visuals';
import { setUi, useUi } from '../ui-state';
import { useReadOnly, useVault } from '../vault-hooks';

function close() {
  setUi({ palette: false });
}

/** Results shown at most, so the palette stays instant on a big vault. */
const MAX_RESULTS = 40;

interface Item {
  id: string;
  label: string;
  hint?: string;
  icon?: IconSvgElement;
  credentialId?: string;
  /** A tag's id, so its row draws the tag's own icon. */
  tagId?: string;
  run: () => void;
  /** ⌘↵: copy the credential's main secret instead of opening it. */
  alt?: () => void;
}

/**
 * ⌘K: jump to any credential or run any action by typing. It opens and closes with
 * no animation, since it's used many times a day; ↑↓ move, ↵ opens, ⌘↵ copies the
 * main secret.
 */
export function CommandPalette() {
  const { palette } = useUi();
  return (
    <Dialog.Root open={palette} onOpenChange={(open) => setUi({ palette: open })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Popup
          aria-label="Command palette"
          className="fixed top-[12vh] left-1/2 z-50 flex max-h-[70dvh] w-[min(calc(100vw-var(--space-xl)),var(--size-sheet-width))] -translate-x-1/2 flex-col overflow-hidden rounded-panel border border-hairline bg-menu shadow-window outline-none max-md:top-[max(env(safe-area-inset-top),var(--space-s))]"
        >
          {palette && <PaletteBody />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PaletteBody() {
  const vault = useVault();
  const readOnly = useReadOnly();
  const { session } = useSession();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const items = useMemo<Item[]>(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (text: string) => words.every((w) => text.toLowerCase().includes(w));
    const commands: Item[] = [
      ...(readOnly
        ? []
        : [
            {
              id: 'new',
              label: 'New credential',
              icon: Add01Icon,
              run: () => setUi({ palette: false, editor: { mode: 'new', instant: true } }),
            },
            {
              id: 'import',
              label: 'Import files',
              icon: Upload01Icon,
              run: () => void navigate({ to: '/import' }),
            },
          ]),
      {
        id: 'expiring',
        label: 'Expiring soon',
        icon: Clock01Icon,
        run: () => void navigate({ to: '/', search: { view: 'expiring' } }),
      },
      {
        id: 'rotation',
        label: 'Rotation due',
        icon: RefreshIcon,
        run: () => void navigate({ to: '/', search: { view: 'rotation' } }),
      },
      {
        id: 'settings',
        label: 'Settings',
        icon: Settings01Icon,
        run: () => void navigate({ to: '/settings' }),
      },
      {
        id: 'lock',
        label: 'Lock',
        hint: `${MOD_KEY}⇧L`,
        icon: LockIcon,
        run: () => session.lock(),
      },
      ...vault.tags.map((t) => ({
        id: `tag-${t.id}`,
        tagId: t.id,
        label: `Go to ${t.name}`,
        run: () => void navigate({ to: '/', search: { tags: [t.id] } }),
      })),
    ];
    const credentials: Item[] = [];
    for (const credential of Object.values(vault.credentials)) {
      const v = currentVersion(credential);
      if (v.deleted) continue;
      const tags = tagsOf(v, vault.tags);
      const text = [
        v.name,
        kindLabel(v.kind, vault.customKinds),
        v.provider ?? '',
        ...tags.map((t) => t.name),
        ...Object.values(v.env),
      ].join(' ');
      if (words.length > 0 && !matches(text)) continue;
      const def = kind(v.kind, vault.customKinds);
      const mainField = def?.fields.find((f) => f.secret && v.fields[f.key]);
      credentials.push({
        id: credential.id,
        credentialId: credential.id,
        label: v.name,
        hint: [kindLabel(v.kind, vault.customKinds), ...tags.map((t) => t.name)].join(' · '),
        run: () => void navigate({ to: '/c/$id', params: { id: credential.id } }),
        alt: mainField
          ? () =>
              void copySecret(
                v.fields[mainField.key] ?? '',
                mainField.label,
                vault.settings.clipboardClearSeconds,
              )
          : undefined,
      });
    }
    credentials.sort((a, b) => a.label.localeCompare(b.label));
    const shownCommands =
      words.length > 0 ? commands.filter((c) => matches(c.label)) : commands.slice(0, 3);
    return [...credentials.slice(0, MAX_RESULTS), ...shownCommands];
  }, [query, vault, readOnly, navigate, session]);

  const index = Math.min(active, Math.max(items.length - 1, 0));

  function choose(item: Item | undefined, alt: boolean) {
    if (!item) return;
    close();
    (alt && item.alt ? item.alt : item.run)();
  }

  return (
    <>
      {/* No focus ring: the palette is one search field, and its caret already shows where typing goes. A ring here
          drew square inside the rounded panel and showed even when opened with the mouse. */}
      <div className="flex items-center gap-2.5 border-b border-hairline px-4">
        <Icon icon={Search01Icon} size="large" className="text-secondary" />
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(items[index], e.metaKey || e.ctrlKey);
            }
          }}
          placeholder="Search credentials and actions"
          aria-controls="palette-results"
          aria-activedescendant={items[index] ? `palette-${items[index].id}` : undefined}
          role="combobox"
          aria-expanded
          className="h-12 flex-1 bg-transparent text-section text-primary outline-none placeholder:text-secondary max-md:h-14"
        />
        <Kbd>esc</Kbd>
      </div>
      <div id="palette-results" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {items.length === 0 && <p className="px-3 py-6 text-center text-secondary">No matches.</p>}
        {items.map((item, i) => {
          const v = item.credentialId ? vault.credentials[item.credentialId] : undefined;
          const version = v ? currentVersion(v) : undefined;
          const tag = item.tagId ? vault.tags.find((t) => t.id === item.tagId) : undefined;
          return (
            <div
              key={item.id}
              id={`palette-${item.id}`}
              role="option"
              aria-selected={i === index}
              onPointerMove={() => setActive(i)}
              tabIndex={-1}
              onClick={() => choose(item, false)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') choose(item, event.metaKey || event.ctrlKey);
              }}
              className={cn(
                'flex h-11 cursor-default items-center gap-3 rounded-(--keys-radius-palette-row) px-2.5',
                i === index && 'bg-highlight',
              )}
            >
              {version ? (
                <CredentialGlyph version={version} customKinds={vault.customKinds} />
              ) : tag ? (
                <TagTile tag={tag} />
              ) : (
                <span className="flex size-8 items-center justify-center text-secondary">
                  {item.icon && <Icon icon={item.icon} size="large" />}
                </span>
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-body text-primary">{item.label}</span>
                {item.hint && (
                  <span className="flex items-center gap-1.5 truncate text-caption text-secondary">
                    {item.hint}
                  </span>
                )}
              </span>
              {version?.environment && <EnvironmentTag environment={version.environment} />}
              {i === index && item.alt && (
                <span className="flex items-center gap-1 text-caption text-secondary">
                  <Icon icon={Copy01Icon} size="row" />
                  <Kbd>{`${MOD_KEY}↵`}</Kbd>
                </span>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
