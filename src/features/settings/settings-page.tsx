import {
  Add01Icon,
  Delete02Icon,
  Download01Icon,
  LockIcon,
  MoreHorizontalIcon,
  PencilEdit01Icon,
} from '@hugeicons/core-free-icons';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { appendVersion, currentVersion } from '@/core/merge';
import type { Project, VaultDoc, VaultSettings } from '@/core/model';
import { cn } from '@/lib/cn';
import { MOD_KEY } from '@/lib/media';
import { Button, IconButton } from '@/ui/button';
import { Confirm, Sheet } from '@/ui/dialog';
import { FormField, TextInput } from '@/ui/field';
import { Kbd } from '@/ui/kbd';
import { Menu } from '@/ui/menu';
import { Segmented } from '@/ui/segmented';
import { Select } from '@/ui/select';
import { ProjectDot } from '@/ui/tag';
import { PasskeyCancelledError } from '@/vault/passkeys';
import { useSession } from '@/vault/react';

import { formatDate } from '../credential/format';
import { guessDeviceName } from '../gate/device-name';
import { setUi } from '../ui-state';
import { useVault } from '../vault-hooks';
import { setTheme, useThemePreference, type ThemePreference } from './theme';

const AUTO_LOCK_MINUTES = [1, 5, 15, 30, 60] as const;
const CLIPBOARD_SECONDS = [15, 30, 60, 120] as const;
const EXPIRY_WARNING_DAYS = [7, 14, 30, 60, 90] as const;

const THEMES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const satisfies readonly { value: ThemePreference; label: string }[];

/** Project colours: hues spread round the wheel so neighbours never look alike. */
const PROJECT_HUES = [
  { hue: 25, name: 'Red' },
  { hue: 60, name: 'Orange' },
  { hue: 95, name: 'Yellow' },
  { hue: 145, name: 'Green' },
  { hue: 190, name: 'Teal' },
  { hue: 250, name: 'Blue' },
  { hue: 295, name: 'Purple' },
  { hue: 350, name: 'Pink' },
] as const;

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
      <div className="flex h-6 items-center justify-between px-1">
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
 * arrived (a passkey or project added), so only they fade in, not the whole list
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
}: {
  label: ReactNode;
  caption?: ReactNode;
  children?: ReactNode;
  className?: string;
  inline?: boolean;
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
        {caption && <span className="text-caption leading-reading text-secondary">{caption}</span>}
      </div>
      {children && (
        <div className="flex shrink-0 items-center gap-2 max-md:self-start">{children}</div>
      )}
    </div>
  );
}

/**
 * Settings: unlocking, security, reminders, appearance, data, projects and about.
 * Every change saves straight away; only a failure says anything.
 */
export function SettingsPage() {
  const vault = useVault();
  const { session } = useSession();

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
        <ProjectsGroup vault={vault} />
        <AboutGroup />
      </div>
    </div>
  );
}

function UnlockingGroup({ vault }: { vault: VaultDoc }) {
  const { session } = useSession();
  const passkeys = vault.slots.filter((s) => s.type === 'passkey');
  const recovery = vault.slots.find((s) => s.type === 'recovery');
  const [adding, setAdding] = useState(false);
  const removing = useSubject<{ slotId: string; label: string }>();
  const onlyOne = passkeys.length <= 1;
  const arrived = useArrived(passkeys.map((s) => s.slotId));

  async function remove(slotId: string, label: string) {
    try {
      await session.removePasskey(slotId);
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
            disabled={onlyOne}
            onClick={() => removing.show({ slotId: slot.slotId, label: slot.label })}
          />
        </Row>
      ))}
      <Row label="Add a passkey" caption="Unlock from another device or security key.">
        <Button icon={Add01Icon} onClick={() => setAdding(true)}>
          Add
        </Button>
      </Row>
      <Row
        label="Recovery key"
        caption={`Shown once, at setup${recovery ? ` on ${formatDate(recovery.createdAt)}` : ''}. It opens the vault and your backups if every passkey is lost. Keep it printed somewhere safe.`}
      />

      <AddPasskeySheet open={adding} onOpenChange={setAdding} />
      <Confirm
        open={removing.open}
        onOpenChange={removing.setOpen}
        title={`Remove ${removing.subject?.label ?? 'passkey'}?`}
        description="It won’t unlock Keys anymore. Your other passkeys and the recovery key still will."
        confirmLabel="Remove"
        danger
        onConfirm={() => {
          if (removing.subject) void remove(removing.subject.slotId, removing.subject.label);
        }}
      />
    </Group>
  );
}

/**
 * Names a new passkey, then hands over to the browser's passkey prompts. The
 * sheet stays open while they're up, so a cancelled prompt can be tried again.
 */
function AddPasskeySheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { session } = useSession();
  const [name, setName] = useState(guessDeviceName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const trimmed = name.trim();

  async function add() {
    if (!trimmed || busy) return;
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
          <Button variant="primary" disabled={!trimmed || busy} onClick={() => void add()}>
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
  const { session } = useSession();
  const [exporting, setExporting] = useState(false);
  const credentials = Object.values(vault.credentials);
  const versions = credentials.reduce((sum, c) => sum + c.versions.length, 0);
  const files = new Set(
    credentials.flatMap((c) => c.versions.flatMap((v) => Object.values(v.files).map((f) => f.id))),
  ).size;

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
        caption="Every object, still encrypted. The age tool and your recovery key open it."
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

function ProjectsGroup({ vault }: { vault: VaultDoc }) {
  const { session } = useSession();
  const editing = useSubject<Project>();
  const deleting = useSubject<Project>();
  const arrivedProject = useArrived(vault.projects.map((p) => p.id));
  const counts = new Map<string, number>();
  for (const credential of Object.values(vault.credentials)) {
    const v = currentVersion(credential);
    if (!v.deleted && v.project) counts.set(v.project, (counts.get(v.project) ?? 0) + 1);
  }

  /**
   * Removes the project and unsets it on every credential that has it, each as a
   * new version, so history still shows which project it was in.
   */
  async function remove(project: Project) {
    try {
      await session.save((draft) => {
        draft.projects = draft.projects.filter((p) => p.id !== project.id);
        for (const credential of Object.values(draft.credentials)) {
          const current = currentVersion(credential);
          if (current.project !== project.id) continue;
          const { project: _unset, ...rest } = current;
          appendVersion(credential, rest);
        }
      });
      toast.success(`${project.name} deleted`);
    } catch {
      toast.error(`Couldn’t delete ${project.name}. Try again.`);
    }
  }

  return (
    <Group
      title="Projects"
      action={
        <Button
          size="small"
          variant="ghost"
          icon={Add01Icon}
          onClick={() => setUi({ newProject: true })}
        >
          New project
        </Button>
      }
    >
      {vault.projects.length === 0 && (
        <Row label="No projects yet" caption="Group credentials by app or service." />
      )}
      {vault.projects.map((project) => {
        const count = counts.get(project.id) ?? 0;
        return (
          <div
            key={project.id}
            className={cn(
              'flex min-h-(--size-settings-row-list-item-height) items-center gap-3 px-4 py-1.5',
              arrivedProject(project.id) && 'enter',
            )}
          >
            <ProjectDot hue={project.hue} className="size-2.5" />
            <span className="min-w-0 flex-1 truncate text-body text-primary">{project.name}</span>
            <span className="tabular text-caption text-secondary">
              {plural(count, 'credential', 'credentials')}
            </span>
            <Menu
              trigger={
                <IconButton
                  icon={MoreHorizontalIcon}
                  label={`${project.name} options`}
                  tooltip={false}
                />
              }
              actions={[
                {
                  label: 'Rename or recolour',
                  icon: PencilEdit01Icon,
                  onSelect: () => editing.show(project),
                },
                null,
                {
                  label: 'Delete',
                  icon: Delete02Icon,
                  danger: true,
                  onSelect: () => deleting.show(project),
                },
              ]}
            />
          </div>
        );
      })}

      <EditProjectSheet
        project={editing.subject}
        open={editing.open}
        onClose={() => editing.setOpen(false)}
      />
      <Confirm
        open={deleting.open}
        onOpenChange={deleting.setOpen}
        title={`Delete ${deleting.subject?.name ?? 'project'}?`}
        description={
          deleting.subject && (counts.get(deleting.subject.id) ?? 0) > 0
            ? `Its ${plural(counts.get(deleting.subject.id) ?? 0, 'credential stays', 'credentials stay')} in the vault, without a project.`
            : 'No credentials are in it.'
        }
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          if (deleting.subject) void remove(deleting.subject);
        }}
      />
    </Group>
  );
}

function EditProjectSheet({
  project,
  open,
  onClose,
}: {
  project: Project | undefined;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Edit project"
      width="confirm"
    >
      {project && <EditProjectForm key={project.id} project={project} onClose={onClose} />}
    </Sheet>
  );
}

function EditProjectForm({ project, onClose }: { project: Project; onClose: () => void }) {
  const { session } = useSession();
  const [name, setName] = useState(project.name);
  const [hue, setHue] = useState(project.hue);
  const trimmed = name.trim();

  function save() {
    if (!trimmed) return;
    onClose();
    session
      .save((draft) => {
        const target = draft.projects.find((p) => p.id === project.id);
        if (!target) return;
        target.name = trimmed;
        target.hue = hue;
      })
      .catch(() => toast.error(`Couldn’t save ${trimmed}. Try again.`));
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <FormField label="Name">
        <TextInput value={name} onChange={(e) => setName(e.currentTarget.value)} />
      </FormField>
      <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1">
        {PROJECT_HUES.map((option) => (
          <button
            key={option.hue}
            type="button"
            role="radio"
            aria-checked={hue === option.hue}
            aria-label={option.name}
            onClick={() => setHue(option.hue)}
            className="pressable flex size-(--size-touch-target) items-center justify-center rounded-pill aria-checked:bg-highlight hover:bg-raised"
          >
            <ProjectDot hue={option.hue} className="size-4" />
          </button>
        ))}
      </div>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!trimmed}>
          Save
        </Button>
      </div>
    </form>
  );
}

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
