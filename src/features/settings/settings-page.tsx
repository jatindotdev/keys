import {
  Add01Icon,
  Delete02Icon,
  Download01Icon,
  LockIcon,
  MoreHorizontalIcon,
  PencilEdit01Icon,
} from '@hugeicons/core-free-icons';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import type { Tag, VaultDoc, VaultSettings } from '@/core/model';
import { tagCounts } from '@/core/tags';
import { cn } from '@/lib/cn';
import { MOD_KEY } from '@/lib/media';
import { Button, IconButton } from '@/ui/button';
import { Confirm, Sheet } from '@/ui/dialog';
import { FormField, TextInput } from '@/ui/field';
import { Kbd } from '@/ui/kbd';
import { Menu } from '@/ui/menu';
import { Segmented } from '@/ui/segmented';
import { Select } from '@/ui/select';
import { PasskeyCancelledError } from '@/vault/passkeys';
import { useSession } from '@/vault/react';
import type { NoRecovery, RecoveryInfo } from '@/vault/types';

import { formatDate } from '../credential/format';
import { guessDeviceName } from '../gate/device-name';
import { openRecoveryChange, type RecoveryChange, takeReturning } from '../gate/recovery-change';
import { endingOfChecking, endingOfUndo } from '../gate/recovery-ending';
import { DeleteTagConfirm } from '../tags/tag-sheet';
import { TagTile } from '../tags/tag-visuals';
import { setUi } from '../ui-state';
import { useReadOnly, useVault } from '../vault-hooks';
import { setTheme, useThemePreference, type ThemePreference } from './theme';

const AUTO_LOCK_MINUTES = [1, 5, 15, 30, 60] as const;
const CLIPBOARD_SECONDS = [15, 30, 60, 120] as const;
const EXPIRY_WARNING_DAYS = [7, 14, 30, 60, 90] as const;

const THEMES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const satisfies readonly { value: ThemePreference; label: string }[];

/**
 * The build's version, when the build defines one (`VITE_APP_VERSION`); "dev"
 * while running from source.
 */
const APP_VERSION: string =
  typeof import.meta.env.VITE_APP_VERSION === 'string' && import.meta.env.VITE_APP_VERSION !== ''
    ? import.meta.env.VITE_APP_VERSION
    : 'dev';

const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: [MOD_KEY, 'K'], label: 'Search and commands' },
  { keys: ['N'], label: 'New credential' },
  { keys: ['/'], label: 'Search the list' },
  { keys: ['E'], label: 'Edit the open credential' },
  { keys: [MOD_KEY, '⇧', 'L'], label: 'Lock' },
  { keys: ['↑', '↓'], label: 'Move through the list' },
];

/** Options for a numeric setting, labelled with their unit. */
function numberOptions(values: readonly number[], unit: (n: number) => string) {
  return values.map((n) => ({ value: String(n), label: unit(n) }));
}

/** Offers the stored value too when it isn't one of the presets, so the select never shows blank. */
function withCurrent(values: readonly number[], current: number): number[] {
  return values.includes(current) ? [...values] : [...values, current].toSorted((a, b) => a - b);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * A sheet's subject that outlives its closing, so the sheet keeps its words while
 * it animates out instead of flashing a fallback.
 */
function useSubject<T>() {
  const [subject, setSubject] = useState<T | undefined>();
  const [open, setOpen] = useState(false);
  return {
    subject,
    open,
    show(next: T) {
      setSubject(next);
      setOpen(true);
    },
    setOpen,
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** A titled group of rows on the card surface, as in the kit's settings window. */
function Group({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex h-6 items-center justify-between">
        <h2 className="text-(length:--type-group-label-size) font-medium text-secondary">
          {title}
        </h2>
        {action}
      </div>
      <div className="flex flex-col divide-y divide-hairline rounded-card bg-card">{children}</div>
    </section>
  );
}

/**
 * One setting: label and caption on the left, its control on the right. On a
 * phone the control drops below the words so long captions keep their width.
 */
/**
 * Which keys weren't there when the list first rendered: the rows that just
 * arrived (a passkey or tag added), so only they fade in, not the whole list
 * on every visit.
 */
function useArrived(keys: string[]): (key: string) => boolean {
  const [initial] = useState(() => new Set(keys));
  return (key) => !initial.has(key);
}

/**
 * A settings row. On a phone the control drops under the text, except `inline` rows whose
 * control is one icon button: stacked, it sat alone on its own line under the label.
 */
function Row({
  label,
  caption,
  children,
  className,
  inline,
  steady,
}: {
  label: ReactNode;
  caption?: ReactNode;
  children?: ReactNode;
  className?: string;
  inline?: boolean;
  /** For a caption that changes in place: always as tall as its longest one, so no row moves. */
  steady?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex min-h-(--size-settings-row-select-height) items-center gap-4 px-4 py-2.5',
        !inline && 'max-md:flex-col max-md:items-stretch max-md:gap-2',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body text-primary [overflow-wrap:anywhere]">{label}</span>
        {caption && (
          <span
            className={cn(
              'text-caption leading-reading text-secondary',
              steady && 'min-h-[2lh] max-md:min-h-[3lh]',
            )}
          >
            {caption}
          </span>
        )}
      </div>
      {children && (
        <div className="flex shrink-0 items-center gap-2 max-md:self-start">{children}</div>
      )}
    </div>
  );
}

/**
 * Settings: unlocking, security, reminders, appearance, data, tags and about.
 * Every change saves straight away; only a failure says anything.
 */
export function SettingsPage() {
  const vault = useVault();
  const readOnly = useReadOnly();
  const { session } = useSession();

  // @action settings.auto-lock
  // @action settings.clipboard
  // @action settings.expiry-warning
  function saveSetting<K extends keyof VaultSettings>(key: K, value: VaultSettings[K]) {
    session
      .save((draft) => {
        draft.settings[key] = value;
      })
      .catch(() => toast.error('Couldn’t save that setting. Try again.'));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-(--keys-detail-max) flex-col gap-6 px-6 pt-5 pb-12 max-md:px-4 max-md:pt-[max(env(safe-area-inset-top),var(--space-l))]">
        <header className="flex items-center justify-between gap-2">
          <h1 className="text-page font-semibold text-primary">Settings</h1>
          <Button className="md:hidden" icon={LockIcon} onClick={() => session.lock()}>
            Lock
          </Button>
        </header>

        <UnlockingGroup vault={vault} />

        <Group title="Security">
          <Row label="Lock after" caption="Locks when you haven’t used Keys for this long.">
            <Select
              disabled={readOnly}
              label="Lock after"
              value={String(vault.settings.autoLockMinutes)}
              onChange={(v) => saveSetting('autoLockMinutes', Number(v))}
              options={numberOptions(
                withCurrent(AUTO_LOCK_MINUTES, vault.settings.autoLockMinutes),
                (n) => plural(n, 'minute', 'minutes'),
              )}
            />
          </Row>
          <Row
            label="Clear copied values"
            caption="Clears when you come back to Keys if you’ve switched away."
          >
            <Select
              disabled={readOnly}
              label="Clear copied values after"
              value={String(vault.settings.clipboardClearSeconds)}
              onChange={(v) => saveSetting('clipboardClearSeconds', Number(v))}
              options={numberOptions(
                withCurrent(CLIPBOARD_SECONDS, vault.settings.clipboardClearSeconds),
                (n) => plural(n, 'second', 'seconds'),
              )}
            />
          </Row>
        </Group>

        <Group title="Reminders">
          <Row
            label="Warn before expiry"
            caption="Credentials show in Expiring soon this far ahead."
          >
            <Select
              disabled={readOnly}
              label="Warn before expiry"
              value={String(vault.settings.expiryWarningDays)}
              onChange={(v) => saveSetting('expiryWarningDays', Number(v))}
              options={numberOptions(
                withCurrent(EXPIRY_WARNING_DAYS, vault.settings.expiryWarningDays),
                (n) => plural(n, 'day', 'days'),
              )}
            />
          </Row>
        </Group>

        <AppearanceGroup />
        <DataGroup vault={vault} />
        <TagsGroup vault={vault} />
        <AboutGroup />
      </div>
    </div>
  );
}

const UNKNOWN_SLOT_LABELS = { passkey: 'Unknown passkey', cli: 'Unknown CLI' } as const;

// @action slots.list
function UnlockingGroup({ vault }: { vault: VaultDoc }) {
  const { session, snapshot } = useSession();
  const readOnly = useReadOnly();
  const { unknownSlots = [] } = snapshot;
  const passkeys = vault.slots.filter((s) => s.type === 'passkey');
  const clis = vault.slots.filter((s) => s.type === 'cli');
  const [adding, setAdding] = useState(false);
  const removing = useSubject<{ slotId: string; label: string; cli: boolean; unknown?: boolean }>();
  const onlyOne = passkeys.length <= 1;
  const arrived = useArrived([...passkeys, ...clis, ...unknownSlots].map((s) => s.slotId));

  // @action slots.remove
  async function remove(slotId: string, label: string) {
    try {
      await session.removeSlot(slotId);
      toast.success(`${label} removed`);
    } catch (error) {
      toast.error(errorMessage(error, `Couldn’t remove ${label}.`));
    }
  }

  return (
    <Group title="Unlocking">
      {passkeys.map((slot) => (
        <Row
          key={slot.slotId}
          inline
          className={cn(arrived(slot.slotId) && 'enter')}
          label={slot.label}
          caption={
            onlyOne
              ? `Added ${formatDate(slot.createdAt)}. Your only passkey, so it can’t be removed.`
              : `Added ${formatDate(slot.createdAt)}`
          }
        >
          <IconButton
            icon={Delete02Icon}
            label={`Remove ${slot.label}`}
            disabled={onlyOne || readOnly}
            onClick={() => removing.show({ slotId: slot.slotId, label: slot.label, cli: false })}
          />
        </Row>
      ))}
      {clis.map((slot) => (
        <Row
          key={slot.slotId}
          inline
          className={cn(arrived(slot.slotId) && 'enter')}
          label={slot.label}
          caption={`Added ${formatDate(slot.createdAt)}. Unlocks the keys command with Touch ID.`}
        >
          <IconButton
            icon={Delete02Icon}
            label={`Remove ${slot.label}`}
            disabled={readOnly}
            onClick={() => removing.show({ slotId: slot.slotId, label: slot.label, cli: true })}
          />
        </Row>
      ))}
      {unknownSlots.map(({ slotId, type, uploaded }) => {
        const label = UNKNOWN_SLOT_LABELS[type];
        return (
          <Row
            key={slotId}
            inline
            className={cn(arrived(slotId) && 'enter')}
            label={label}
            caption={`Added ${formatDate(uploaded)}. This vault doesn’t list it, but it may still unlock Keys.`}
          >
            <IconButton
              icon={Delete02Icon}
              label={`Remove ${label}, added ${formatDate(uploaded)}`}
              disabled={readOnly}
              onClick={() => removing.show({ slotId, label, cli: type === 'cli', unknown: true })}
            />
          </Row>
        );
      })}
      <Row label="Add a passkey" caption="Unlock from another device or security key.">
        <Button icon={Add01Icon} disabled={readOnly} onClick={() => setAdding(true)}>
          Add
        </Button>
      </Row>
      <RecoveryRow recovery={snapshot.recovery} noRecovery={snapshot.noRecovery} />

      <AddPasskeySheet open={adding} onOpenChange={setAdding} />
      <Confirm
        open={removing.open}
        onOpenChange={removing.setOpen}
        title={
          removing.subject?.unknown
            ? `Remove this ${removing.subject.cli ? 'unknown CLI' : 'unknown passkey'}?`
            : `Remove ${removing.subject?.label ?? 'passkey'}?`
        }
        description={
          removing.subject?.unknown && !removing.subject.cli
            ? 'It won’t unlock Keys anymore. If it’s one of yours, you can add it again.'
            : removing.subject?.cli
              ? 'The keys command on that Mac won’t unlock anymore. Run keys login there to add it back.'
              : snapshot.recovery
                ? 'It won’t unlock Keys anymore. Your other passkeys and the recovery key still will.'
                : 'It won’t unlock Keys anymore. Your other passkeys still will.'
        }
        confirmLabel="Remove"
        danger
        onConfirm={() => {
          if (removing.subject) void remove(removing.subject.slotId, removing.subject.label);
        }}
      />
    </Group>
  );
}

/** What the recovery key's row says. */
function recoveryCaption(recovery?: RecoveryInfo, noRecovery?: NoRecovery): string {
  if (!recovery) {
    if (noRecovery?.kind !== 'none') {
      return noRecovery?.isShown
        ? 'Keys couldn’t check if your recovery key works. Keep it until Keys can.'
        : 'Keys couldn’t check for a recovery key.';
    }
    return noRecovery.waitingSince
      ? `Its file is missing. The new key from ${formatDate(noRecovery.waitingSince)} opens the vault until you create another.`
      : 'There is none yet. If you lose every passkey, nothing else opens the vault or your backups.';
  }
  const { madeAt, unfinishedSince, isUnchecked, isUnrecorded } = recovery;
  if (isUnchecked) {
    return 'Keys couldn’t check which recovery key works. Keep both until it can.';
  }
  if (unfinishedSince) {
    return `You started replacing it on ${formatDate(unfinishedSince)}. The old and the new key both open the vault until you finish.`;
  }
  if (isUnrecorded) {
    return `Made on ${formatDate(madeAt)}. Keys can’t tell if it was ever shown. If you don’t have it, replace it.`;
  }
  return `Shown once, on ${formatDate(madeAt)}. It opens the vault and your backups if every passkey is lost. Keep it printed somewhere safe.`;
}

/**
 * The recovery key's date, and replacing it. Half done, it offers to finish or undo instead, and
 * with none on the server, to create one.
 */
// @action recovery.when
function RecoveryRow({
  recovery,
  noRecovery,
}: {
  recovery?: RecoveryInfo;
  noRecovery?: NoRecovery;
}) {
  const { session } = useSession();
  const { history } = useRouter();
  const readOnly = useReadOnly();
  const [undoing, setUndoing] = useState(false);
  /** The replacement the dialog was opened for: a refresh may find it gone, or another one. */
  const undoingSince = useRef<string>(undefined);
  const [busy, setBusy] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (takeReturning()) opener.current?.focus();
  }, []);

  // The pressed button is off meanwhile, and may be another one after.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) opener.current?.focus();
    wasBusy.current = busy;
  }, [busy]);

  function open(change: RecoveryChange) {
    openRecoveryChange(change, history, () => {
      session.cancelPasskey();
      session.cancelRecoveryReplacement();
    });
  }

  // @action recovery.undo
  async function undo() {
    setBusy(true);
    try {
      const ending = endingOfUndo(await session.undoRecoveryReplacement(undoingSince.current));
      if (!('toast' in ending)) open(ending);
      else if (ending.isError) toast.error(ending.toast);
      else toast.success(ending.toast);
    } catch (error) {
      toast.error(errorMessage(error, 'Couldn’t undo it. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  // @action recovery.check
  async function check() {
    setBusy(true);
    try {
      const outcome = await session.checkRecovery();
      if (outcome) open(endingOfChecking(outcome));
      else await session.refresh();
      if (session.getSnapshot().noRecovery?.kind === 'unchecked' && !outcome) {
        toast.error('Couldn’t check. Try again.');
      }
    } catch (error) {
      toast.error(errorMessage(error, 'Couldn’t check. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  const isUnchecked = recovery ? recovery.isUnchecked : noRecovery?.kind !== 'none';

  return (
    <>
      <Row steady label="Recovery key" caption={recoveryCaption(recovery, noRecovery)}>
        {isUnchecked ? (
          <Button ref={opener} disabled={busy} onClick={() => void check()}>
            Check again
          </Button>
        ) : !recovery ? (
          <Button ref={opener} disabled={readOnly} onClick={() => open('create')}>
            Create
          </Button>
        ) : recovery.unfinishedSince ? (
          <>
            <Button
              disabled={readOnly || busy}
              onClick={() => {
                undoingSince.current = recovery.unfinishedSince;
                setUndoing(true);
              }}
            >
              Undo
            </Button>
            <Button ref={opener} disabled={readOnly || busy} onClick={() => open('finish')}>
              Finish
            </Button>
          </>
        ) : (
          <Button ref={opener} disabled={readOnly} onClick={() => open('replace')}>
            Replace
          </Button>
        )}
      </Row>
      <Confirm
        open={undoing}
        onOpenChange={setUndoing}
        title="Undo the new recovery key?"
        description="The new key stops working. Your old one stays. You’ll be asked for your passkey."
        confirmLabel="Undo"
        onConfirm={() => void undo()}
      />
    </>
  );
}

/**
 * Names a new passkey, then hands over to the browser's passkey prompts. The
 * sheet stays open while they're up, so a cancelled prompt can be tried again.
 */
// @action slots.add-passkey
function AddPasskeySheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { session } = useSession();
  const readOnly = useReadOnly();
  const [name, setName] = useState(guessDeviceName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const trimmed = name.trim();

  async function add() {
    if (!trimmed || busy || readOnly) return;
    setBusy(true);
    setError(undefined);
    try {
      await session.addPasskey(trimmed);
      toast.success(`${trimmed} added`);
      onOpenChange(false);
      setName(guessDeviceName());
    } catch (caught) {
      if (!(caught instanceof PasskeyCancelledError))
        setError(errorMessage(caught, 'Couldn’t add the passkey.'));
    } finally {
      setBusy(false);
    }
  }

  function setOpen(next: boolean) {
    if (!next && busy) session.cancelPasskey();
    if (!next) setError(undefined);
    onOpenChange(next);
  }

  return (
    <Sheet
      open={open}
      onOpenChange={setOpen}
      title="Add a passkey"
      description="Your browser asks twice: once to make it, once to use it."
      width="confirm"
      footer={
        <>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!trimmed || busy || readOnly}
            onClick={() => void add()}
          >
            {busy ? 'Waiting for passkey…' : 'Add passkey'}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <FormField label="Name" hint="So you can tell your passkeys apart." error={error}>
          <TextInput value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={60} />
        </FormField>
      </form>
    </Sheet>
  );
}

// @action settings.theme
function AppearanceGroup() {
  const theme = useThemePreference();
  return (
    <Group title="Appearance">
      <Row label="Theme" caption="Saved on this device only.">
        <Segmented label="Theme" value={theme} onChange={setTheme} options={THEMES} />
      </Row>
    </Group>
  );
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Today as YYYY-MM-DD in local time, for the backup's file name. */
function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function DataGroup({ vault }: { vault: VaultDoc }) {
  const { session, snapshot } = useSession();
  const { recovery, noRecovery } = snapshot;
  const hasTwoKeys = recovery?.unfinishedSince !== undefined && !recovery.isUnchecked;
  const [exporting, setExporting] = useState(false);
  const credentials = Object.values(vault.credentials);
  const versions = credentials.reduce((sum, c) => sum + c.versions.length, 0);
  const files = new Set(
    credentials.flatMap((c) => c.versions.flatMap((v) => Object.values(v.files).map((f) => f.id))),
  ).size;

  // @action backup
  async function exportBackup() {
    setExporting(true);
    try {
      const blob = await session.exportBackup();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `keys-backup-${today()}.tar`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('Couldn’t export the backup. Check your connection and try again.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <Group title="Data">
      <Row
        label="Export encrypted backup"
        caption={
          noRecovery?.kind === 'none'
            ? 'Every object, still encrypted. The age tool needs a recovery key to open it.'
            : `Every object, still encrypted. The age tool and ${hasTwoKeys ? 'either recovery key' : 'your recovery key'} open it.`
        }
      >
        <Button icon={Download01Icon} disabled={exporting} onClick={() => void exportBackup()}>
          {exporting ? 'Exporting…' : 'Export'}
        </Button>
      </Row>
      <dl className="grid grid-cols-3 px-4 py-3">
        {[
          { label: 'Credentials', value: credentials.length },
          { label: 'Versions', value: versions },
          { label: 'Files', value: files },
        ].map((stat) => (
          <div key={stat.label} className="flex flex-col gap-0.5">
            <dt className="text-caption text-secondary">{stat.label}</dt>
            <dd className="tabular text-section font-semibold text-primary">{stat.value}</dd>
          </div>
        ))}
      </dl>
    </Group>
  );
}

function TagsGroup({ vault }: { vault: VaultDoc }) {
  const deleting = useSubject<Tag>();
  const readOnly = useReadOnly();
  const arrivedTag = useArrived(vault.tags.map((t) => t.id));
  const counts = tagCounts(vault);

  return (
    <Group
      title="Tags"
      action={
        <Button
          size="small"
          variant="ghost"
          icon={Add01Icon}
          disabled={readOnly}
          onClick={() => setUi({ tagSheet: { mode: 'new' } })}
        >
          New tag
        </Button>
      }
    >
      {vault.tags.length === 0 && (
        <Row label="No tags yet" caption="Group credentials by app, client or anything else." />
      )}
      {vault.tags.map((tag) => (
        <div
          key={tag.id}
          className={cn(
            'flex min-h-(--size-settings-row-list-item-height) items-center gap-3 px-4 py-1.5',
            arrivedTag(tag.id) && 'enter',
          )}
        >
          <TagTile tag={tag} />
          <span className="min-w-0 flex-1 truncate text-body text-primary" title={tag.name}>
            {tag.name}
          </span>
          <span className="tabular shrink-0 text-caption text-secondary">
            {plural(counts.get(tag.id) ?? 0, 'credential', 'credentials')}
          </span>
          <Menu
            trigger={
              <IconButton icon={MoreHorizontalIcon} label={`${tag.name} options`} tooltip={false} />
            }
            actions={[
              {
                label: 'Rename, icon and colour',
                icon: PencilEdit01Icon,
                disabled: readOnly,
                onSelect: () => setUi({ tagSheet: { mode: 'edit', id: tag.id } }),
              },
              null,
              {
                label: 'Delete',
                icon: Delete02Icon,
                danger: true,
                disabled: readOnly,
                onSelect: () => deleting.show(tag),
              },
            ]}
          />
        </div>
      ))}
      <DeleteTagConfirm
        tag={deleting.subject}
        open={deleting.open}
        onOpenChange={deleting.setOpen}
      />
    </Group>
  );
}

// @action version
function AboutGroup() {
  return (
    <Group title="About">
      <Row label="Version">
        <span className="value text-callout text-secondary">{APP_VERSION}</span>
      </Row>
      <div className="flex flex-col gap-2 px-4 py-3 [@media(pointer:coarse)]:hidden">
        <span className="text-body text-primary">Keyboard shortcuts</span>
        <dl className="flex flex-col">
          {SHORTCUTS.map((shortcut) => (
            <div key={shortcut.label} className="flex h-8 items-center justify-between gap-3">
              <dt className="text-callout text-secondary">{shortcut.label}</dt>
              <dd className="flex items-center gap-0.5">
                {shortcut.keys.map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Group>
  );
}
