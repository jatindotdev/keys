import { Combobox } from '@base-ui/react/combobox';
import {
  Add01Icon,
  ArrowDown01Icon,
  Cancel01Icon,
  Delete02Icon,
  File01Icon,
  Search01Icon,
  Tick02Icon,
  Upload01Icon,
  ViewIcon,
  ViewOffIcon,
  MagicWand01Icon,
  PencilEdit01Icon,
} from '@hugeicons/core-free-icons';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { ENV_OFF, envNames, FILE_ENV_PREFIX, isValidEnvName, parseDotenv } from '@/core/env';
import type { ExpiryResult } from '@/core/expiry';
import { appleKeyIdFromFileName, missingSecret, removeFile, renameFile } from '@/core/files';
import {
  changeKindFields,
  customKindDef,
  ENVIRONMENT_LABELS,
  type Family,
  hasCapability,
  kind,
  KINDS,
  kindNames,
  type KindDef,
  normalize,
  readSource,
} from '@/core/kinds';
import { appendVersion, currentVersion } from '@/core/merge';
import {
  type CredentialVersion,
  type CustomKind,
  ENVIRONMENTS,
  type Environment,
  type FileRef,
  newId,
  type Tag as TagModel,
  type VaultDoc,
} from '@/core/model';
import { estimateStrength, type PasswordOptions, type StrengthLabel } from '@/core/password';
import { credentialsWithShape, provider, providerCredential, lowerFirst } from '@/core/providers';
import { DEFAULT_ROTATION_DAYS, ROTATION_DAYS } from '@/core/rotation';
import { addPendingTags } from '@/core/tags';
import { cn } from '@/lib/cn';
import { MOD_KEY } from '@/lib/media';
import { Button, IconButton } from '@/ui/button';
import { Confirm, Sheet } from '@/ui/dialog';
import { FIELD_CLASSES, FormField, TextArea, TextInput } from '@/ui/field';
import { Icon } from '@/ui/icon';
import { Kbd } from '@/ui/kbd';
import { Segmented } from '@/ui/segmented';
import { Select } from '@/ui/select';
import { Switch } from '@/ui/switch';
import { useSession } from '@/vault/react';

import { KindGlyph } from '../kind-glyph';
import { TagPicker } from '../tags/tag-picker';
import { setUi, useUi, type UiState } from '../ui-state';
import { useVault } from '../vault-hooks';
import { FileNameInput } from './file-name-input';
import { formatBytes, formatDate } from './format';
import { PasswordGenerator } from './password-generator';

/** How long typing rests before Keys reads the expiry date again, so it doesn't parse on every key. */
const EXPIRY_READ_DELAY_MS = 400;

/** The kind picker's groups, in order, with their headings. */
const FAMILIES: readonly { family: Family; label: string }[] = [
  { family: 'secret', label: 'Secrets' },
  { family: 'account', label: 'Accounts' },
  { family: 'certificate', label: 'Certificates and keys' },
  { family: 'infrastructure', label: 'Infrastructure' },
  { family: 'file', label: 'Files' },
];

type VersionContent = Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'>;
type EditorRequest = NonNullable<UiState['editor']>;
type ExpiryMode = 'none' | 'date' | 'read';
type EnvironmentChoice = Environment | 'none';

/** A key and value row for kinds that keep any field (`.env` bundles). */
interface FieldRow {
  id: string;
  key: string;
  value: string;
}

/** Everything the form edits, as the inputs hold it (strings, not parsed values). */
interface Draft {
  kind: string;
  name: string;
  provider?: string;
  providerCredential?: string;
  /** Tag ids, including pending ones from `newTags`. */
  tags: string[];
  /** Tags made in this form by typing a new name, added to the vault on save. */
  newTags: TagModel[];
  environment: EnvironmentChoice;
  fields: Record<string, string>;
  rows: FieldRow[];
  files: Record<string, FileRef>;
  expiry: ExpiryMode;
  /** `YYYY-MM-DD`, as a date input holds it. */
  expiryDate: string;
  rotate: boolean;
  rotateDays: string;
  env: Record<string, string>;
  notes: string;
}

type ReadState =
  | { status: 'idle' }
  | { status: 'reading' }
  | { status: 'done'; result: ExpiryResult };

/** The kind's definition; an unknown kind is edited as free key and value rows. */
function kindOf(id: string, custom: readonly CustomKind[]): KindDef | undefined {
  return kind(id, custom);
}

function acceptsAny(def: KindDef | undefined): boolean {
  return !def || def.acceptsAnyField;
}

// @action credential.new
function emptyDraft(kindId: string, def: KindDef | undefined): Draft {
  return {
    kind: kindId,
    name: '',
    tags: [],
    newTags: [],
    environment: 'none',
    fields: {},
    rows: acceptsAny(def) ? [{ id: newId(), key: '', value: '' }] : [],
    files: {},
    expiry: 'none',
    expiryDate: '',
    rotate: false,
    rotateDays: String(DEFAULT_ROTATION_DAYS),
    env: {},
    notes: '',
  };
}

function draftFrom(v: CredentialVersion, def: KindDef | undefined): Draft {
  const any = acceptsAny(def);
  return {
    kind: v.kind,
    name: v.name,
    provider: v.provider,
    providerCredential: v.providerCredential,
    tags: [...v.tags],
    newTags: [],
    environment: v.environment ?? 'none',
    fields: any ? {} : { ...v.fields },
    rows: any ? Object.entries(v.fields).map(([key, value]) => ({ id: newId(), key, value })) : [],
    files: { ...v.files },
    expiry: !v.expiresAt
      ? 'none'
      : v.expiresSource && v.expiresSource !== 'manual'
        ? 'read'
        : 'date',
    expiryDate: v.expiresAt?.slice(0, 10) ?? '',
    rotate: v.rotateEveryDays !== undefined,
    rotateDays: String(v.rotateEveryDays ?? DEFAULT_ROTATION_DAYS),
    env: { ...v.env },
    notes: v.notes,
  };
}

/** The fields as they'll be saved: single-line values trimmed (pasted tokens carry stray spaces), empty ones dropped. */
// @action credential.field.edit
// @action credential.field.clear
function savedFields(
  draft: Draft,
  def: KindDef | undefined,
  base?: CredentialVersion,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (acceptsAny(def)) {
    for (const row of draft.rows) if (row.key.trim()) out[row.key.trim()] = row.value;
    return out;
  }
  const known = new Set(def?.fields.map((f) => f.key));
  // Keep values the kind doesn't list (from an import or an older build) rather than dropping them silently.
  for (const [key, value] of Object.entries(base?.fields ?? {}))
    if (!known.has(key)) out[key] = value;
  for (const field of def?.fields ?? []) {
    const raw = draft.fields[field.key] ?? '';
    const value = field.multiline ? raw : raw.trim();
    if (value) out[field.key] = value;
  }
  return out;
}

/** The keys an env name can be set for: the kind's fields and each attached file. */
function envKeys(draft: Draft, def: KindDef | undefined): { key: string; label: string }[] {
  return [
    ...(def?.fields ?? []).map((f) => ({ key: f.key, label: f.label })),
    ...Object.keys(draft.files).map((name) => ({ key: `${FILE_ENV_PREFIX}${name}`, label: name })),
  ];
}

// @action credential.rename
// @action credential.environment
// @action credential.notes.write
// @action credential.expiry.set
// @action credential.rotation
// @action tag.assign
function buildVersion(
  draft: Draft,
  def: KindDef | undefined,
  read: ReadState,
  base: CredentialVersion | undefined,
): VersionContent {
  const keys = new Set(envKeys(draft, def).map((k) => k.key));
  const env: Record<string, string> = {};
  for (const [key, name] of Object.entries(draft.env)) {
    if (!keys.has(key)) continue;
    // An off entry (set by the CLI) is kept until its input is edited.
    if (name === ENV_OFF) env[key] = ENV_OFF;
    else if (name.trim()) env[key] = name.trim();
  }
  const out: VersionContent = {
    kind: draft.kind,
    name: draft.name.trim(),
    tags: [...draft.tags],
    notes: draft.notes,
    fields: savedFields(draft, def, base),
    files: { ...draft.files },
    env,
  };
  if (draft.provider && draft.providerCredential) {
    out.provider = draft.provider;
    out.providerCredential = draft.providerCredential;
  }
  if (draft.environment !== 'none') out.environment = draft.environment;
  if (draft.expiry === 'date' && draft.expiryDate) {
    out.expiresAt = new Date(draft.expiryDate).toISOString();
    out.expiresSource = 'manual';
  } else if (draft.expiry === 'read' && read.status === 'done' && read.result.ok) {
    out.expiresAt = read.result.date.toISOString();
    out.expiresSource = read.result.source;
  }
  if (draft.rotate) out.rotateEveryDays = Number(draft.rotateDays);
  if (base?.importedFrom) out.importedFrom = base.importedFrom;
  return out;
}

function closeEditor() {
  setUi({ editor: undefined });
}

/**
 * The editor for new and existing credentials. Mounted once in the app shell and
 * opened through `useUi().editor`. It keeps the last request after closing so the
 * sheet animates out with its content, and remounts the form on each opening so
 * every edit starts from the saved credential.
 */
export function CredentialEditor() {
  const { editor } = useUi();
  const [shown, setShown] = useState<{ request?: EditorRequest; count: number }>({ count: 0 });
  if (editor && editor !== shown.request) setShown({ request: editor, count: shown.count + 1 });
  if (!shown.request) return null;
  return <EditorSheet key={shown.count} request={shown.request} open={Boolean(editor)} />;
}

function EditorSheet({ request, open }: { request: EditorRequest; open: boolean }) {
  const vault = useVault();
  const { session } = useSession();
  const navigate = useNavigate();
  const formId = useId();
  const custom = vault.customKinds;

  const existing = request.mode === 'edit' ? vault.credentials[request.id] : undefined;
  const base = existing ? currentVersion(existing) : undefined;
  const [initial] = useState<Draft | undefined>(() => {
    if (base) return draftFrom(base, kindOf(base.kind, custom));
    if (request.mode === 'new' && request.kind)
      return emptyDraft(request.kind, kindOf(request.kind, custom));
    return undefined;
  });
  const [draft, setDraft] = useState<Draft | undefined>(initial);
  const [fade, setFade] = useState(false);
  const [read, setRead] = useState<ReadState>(() =>
    base?.expiresAt && base.expiresSource && base.expiresSource !== 'manual'
      ? {
          status: 'done',
          result: { ok: true, date: new Date(base.expiresAt), source: base.expiresSource },
        }
      : { status: 'idle' },
  );
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  /** A failed save is shown in the sheet, beside Save, where the person is looking. */
  const [saveError, setSaveError] = useState<string>();
  const [uploading, setUploading] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const def = draft ? kindOf(draft.kind, custom) : undefined;
  // ⌘↵ also saves when focus has left the fields (on the sheet itself, or nowhere),
  // but never from a sheet stacked on top, such as a popover or confirm.
  const saveRef = useRef<() => void>(undefined);
  useEffect(() => {
    if (!open || !draft) return undefined;
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.defaultPrevented)
        return;
      const form = document.getElementById(formId);
      const active = document.activeElement;
      const onSheet =
        active === document.body || (form?.closest('[role="dialog"]')?.contains(active) ?? false);
      if (!onSheet || (active && form?.contains(active))) return;
      event.preventDefault();
      saveRef.current?.();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, draft, formId]);
  const dirty = draft !== undefined && JSON.stringify(draft) !== JSON.stringify(initial);
  const errors = draft ? validate(draft, def, read) : {};
  const hasErrors = Object.keys(errors).length > 0;

  function requestClose() {
    if (dirty && !saving) setConfirmDiscard(true);
    else closeEditor();
  }

  // @action credential.kind
  function pickKind(kindId: string, byPointer: boolean) {
    const next = kindOf(kindId, custom);
    setFade(byPointer);
    setDraft((current) => {
      if (!current) return emptyDraft(kindId, next);
      // Changing the kind before saving keeps what was typed where the new kind has a place for it.
      const moved = changeKindFields(current.fields, kindOf(current.kind, custom), next);
      return {
        ...current,
        kind: kindId,
        fields: moved.fields,
        rows:
          acceptsAny(next) && current.rows.length === 0
            ? [{ id: newId(), key: '', value: '' }]
            : current.rows,
      };
    });
  }

  useEffect(() => {
    saveRef.current = () => void save();
  });
  async function save() {
    setSubmitted(true);
    if (!draft || hasErrors || saving || uploading > 0) return;
    if (request.mode === 'edit' && !dirty) {
      closeEditor();
      return;
    }
    const content = buildVersion(draft, def, read, base);
    const id = request.mode === 'edit' ? request.id : newId();
    setSaving(true);
    setSaveError(undefined);
    try {
      await session.save((doc) => {
        let credential = doc.credentials[id];
        if (!credential) {
          credential = { id, versions: [] };
          doc.credentials[id] = credential;
        }
        // New tags typed in the picker join the vault now; one another device just made
        // with the same name is used instead. A tag deleted meanwhile drops off.
        const ids = addPendingTags(
          doc,
          draft.newTags.filter((t) => draft.tags.includes(t.id)),
        );
        const known = new Set(doc.tags.map((t) => t.id));
        const tags = [...new Set(content.tags.map((t) => ids.get(t) ?? t))].filter((t) =>
          known.has(t),
        );
        appendVersion(credential, { ...content, tags });
      });
      closeEditor();
      if (request.mode === 'new') {
        void navigate({ to: '/c/$id', params: { id }, search: (prev) => prev });
        toast.success(`${content.name} added`);
      }
    } catch {
      setSaveError('Couldn’t save. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  }

  const title = request.mode === 'edit' ? `Edit ${base?.name ?? 'credential'}` : 'New credential';

  return (
    <Sheet
      open={open}
      instant={request.instant}
      onOpenChange={(next) => {
        if (!next) requestClose();
      }}
      title={title}
      description={draft ? undefined : 'What kind is it?'}
      footer={
        draft ? (
          <>
            {saveError && (
              <p role="alert" className="text-callout text-danger md:mr-auto md:self-center">
                {saveError}
              </p>
            )}
            <Button onClick={requestClose}>Cancel</Button>
            <Button
              variant="primary"
              type="submit"
              form={formId}
              disabled={saving || uploading > 0}
            >
              {saving ? 'Saving…' : 'Save'}
              <Kbd tone="onAction" className="max-md:hidden">{`${MOD_KEY}↵`}</Kbd>
            </Button>
          </>
        ) : undefined
      }
    >
      <div
        key={draft ? 'form' : 'kinds'}
        className={cn(
          fade &&
            'transition-opacity duration-(--keys-duration-pop-in) ease-out starting:opacity-0',
        )}
      >
        {draft ? (
          // ⌘↵ from any field inside the form saves it.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
          <form
            id={formId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              // React bubbles events through portals: a sheet opened from this form
              // (a confirm, say) submits its own form, which must not save this one.
              if (event.target !== event.currentTarget) return;
              void save();
            }}
            onKeyDown={(event) => {
              if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target))
                return;
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void save();
              }
            }}
          >
            <EditorForm
              draft={draft}
              setDraft={(change) => setDraft((current) => (current ? change(current) : current))}
              def={def}
              vault={vault}
              isNew={request.mode === 'new'}
              errors={submitted ? errors : {}}
              read={read}
              setRead={setRead}
              onChangeKind={() => {
                setFade(true);
                setDraft(undefined);
              }}
              onUpload={(delta) => setUploading((n) => n + delta)}
            />
          </form>
        ) : (
          <KindPicker customKinds={custom} onPick={pickKind} />
        )}
      </div>
      <Confirm
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="Discard changes?"
        description="What you typed here won’t be saved."
        confirmLabel="Discard"
        danger
        onConfirm={closeEditor}
      />
    </Sheet>
  );
}

type Errors = Partial<Record<string, string>>;

/** Inline errors by key: `name`, `expiry`, `row:<id>`, `env:<field>`. */
function validate(draft: Draft, def: KindDef | undefined, read: ReadState): Errors {
  const errors: Errors = {};
  if (!draft.name.trim()) errors.name = 'Give it a name.';
  if (draft.expiry === 'date' && !draft.expiryDate) errors.expiry = 'Pick a date, or choose None.';
  if (draft.expiry === 'read') {
    if (read.status !== 'done') errors.expiry = 'Wait for Keys to read the date.';
    else if (!read.result.ok && read.result.reason !== 'never') errors.expiry = read.result.message;
  }
  if (acceptsAny(def)) {
    const seen = new Set<string>();
    for (const row of draft.rows) {
      const key = row.key.trim();
      if (!key && row.value) errors[`row:${row.id}`] = 'Give this value a name.';
      else if (key && seen.has(key)) errors[`row:${row.id}`] = 'This name is used twice.';
      else if (key && def?.acceptsAnyField && !isValidEnvName(key))
        errors[`row:${row.id}`] = 'Use letters, digits and underscores.';
      seen.add(key);
    }
  }
  // A credential needs its secret: the kind's first secret field, unless a file holds it.
  const main = missingSecret(def, draft.fields, draft.files);
  if (main) errors[`field:${main.key}`] = `Add the ${main.label.toLowerCase()}.`;
  for (const [key, name] of Object.entries(draft.env)) {
    if (name.trim() && !isValidEnvName(name.trim()))
      errors[`env:${key}`] = 'Use letters, digits and underscores.';
  }
  return errors;
}

/* Kind picker */

interface PickerEntry {
  def: KindDef;
  group: string;
}

/**
 * Step one of a new credential: every kind, grouped by family, with your own kinds
 * first. Typing filters; ↑↓ move and ↵ picks, with no motion, as in the palette.
 */
function KindPicker({
  customKinds,
  onPick,
}: {
  customKinds: CustomKind[];
  onPick: (kindId: string, byPointer: boolean) => void;
}) {
  const listId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  // Focus moves here on opening and on coming back from the form, where the
  // sheet's own initial focus doesn't reach.
  useEffect(() => searchRef.current?.focus(), []);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const entries = useMemo<PickerEntry[]>(() => {
    const wanted = normalize(query);
    const matches = (def: KindDef) =>
      !wanted || kindNames(def).some((name) => name.includes(wanted));
    const own = customKinds
      .map((c) => customKindDef(c))
      .filter(matches)
      .map((def) => ({ def, group: 'Your kinds' }));
    const builtIn = FAMILIES.flatMap(({ family, label }) =>
      KINDS.filter((def) => def.family === family && matches(def)).map((def) => ({
        def,
        group: label,
      })),
    );
    return [...own, ...builtIn];
  }, [query, customKinds]);

  const index = Math.min(active, Math.max(entries.length - 1, 0));
  const activeId = entries[index] ? `${listId}-${index}` : undefined;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  return (
    <div className="flex flex-col gap-3">
      <div className="relative">
        <Icon
          icon={Search01Icon}
          size="row"
          className="pointer-events-none absolute top-1/2 left-(--size-field-padding-x) -translate-y-1/2 text-secondary"
        />
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setActive(Math.min(index + 1, entries.length - 1));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActive(Math.max(index - 1, 0));
            } else if (event.key === 'Home' && !query) {
              event.preventDefault();
              setActive(0);
            } else if (event.key === 'End' && !query) {
              event.preventDefault();
              setActive(entries.length - 1);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              const entry = entries[index];
              if (entry) onPick(entry.def.id, false);
            }
          }}
          placeholder="Search kinds"
          aria-label="Search kinds"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={activeId}
          autoComplete="off"
          className={cn(
            FIELD_CLASSES,
            'pl-[calc(var(--size-field-padding-x)*2+var(--size-icon-row))]',
          )}
        />
      </div>
      <div id={listId} role="listbox" aria-label="Kinds" className="flex flex-col">
        {entries.length === 0 && (
          <p className="px-3 py-6 text-center text-secondary">
            No kind matches. Try Generic file or Note.
          </p>
        )}
        {entries.map((entry, i) => (
          <PickerRow
            key={entry.def.id}
            id={`${listId}-${i}`}
            entry={entry}
            heading={i === 0 || entries[i - 1]?.group !== entry.group ? entry.group : undefined}
            active={i === index}
            customKinds={customKinds}
            onHover={() => setActive(i)}
            onPick={() => onPick(entry.def.id, true)}
          />
        ))}
      </div>
    </div>
  );
}

function PickerRow({
  id,
  entry,
  heading,
  active,
  customKinds,
  onHover,
  onPick,
}: {
  id: string;
  entry: PickerEntry;
  heading?: string;
  active: boolean;
  customKinds: CustomKind[];
  onHover: () => void;
  onPick: () => void;
}) {
  return (
    <>
      {heading && (
        <div
          role="presentation"
          className="px-2.5 pt-3 pb-1 text-(length:--type-group-label-size) font-medium text-secondary first:pt-0"
        >
          {heading}
        </div>
      )}
      <div
        id={id}
        role="option"
        aria-selected={active}
        onPointerMove={onHover}
        tabIndex={-1}
        onClick={onPick}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onPick();
        }}
        className={cn(
          'flex h-11 cursor-default items-center gap-3 rounded-menu px-2.5',
          active && 'bg-highlight',
        )}
      >
        <KindGlyph kindId={entry.def.id} customKinds={customKinds} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-body text-primary">{entry.def.label}</span>
          {entry.def.filesHint && (
            <span className="truncate text-caption text-secondary">{entry.def.filesHint}</span>
          )}
        </span>
      </div>
    </>
  );
}

/* The form */

function Group({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  const id = useId();
  return (
    <section
      role="group"
      aria-labelledby={id}
      className="flex flex-col gap-3 border-t border-hairline pt-4 first:border-t-0 first:pt-0"
    >
      <div className="flex h-6 items-center justify-between">
        <h3 id={id} className="text-(length:--type-group-label-size) font-medium text-secondary">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function EditorForm({
  draft,
  setDraft,
  def,
  vault,
  isNew,
  errors,
  read,
  setRead,
  onChangeKind,
  onUpload,
}: {
  draft: Draft;
  setDraft: (change: (draft: Draft) => Draft) => void;
  def: KindDef | undefined;
  vault: VaultDoc;
  isNew: boolean;
  errors: Errors;
  read: ReadState;
  setRead: (state: ReadState) => void;
  onChangeKind: () => void;
  onUpload: (delta: number) => void;
}) {
  const custom = vault.customKinds;
  const nameRef = useRef<HTMLInputElement>(null);
  // A new credential starts at its name: the kind row's Change button would
  // otherwise take the sheet's first focus.
  useEffect(() => {
    if (isNew) nameRef.current?.focus();
  }, [isNew]);
  const update = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const any = acceptsAny(def);
  const showExpiry = !def || hasCapability(def, 'expiry');
  const showRotation = !def || hasCapability(def, 'rotation');
  const showEnv = Boolean(def && !def.acceptsAnyField && hasCapability(def, 'env'));

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-3 rounded-card bg-card px-3 py-2.5">
        <KindGlyph kindId={draft.kind} customKinds={custom} />
        <span className="min-w-0 flex-1 truncate text-primary">{def?.label ?? draft.kind}</span>
        {isNew && (
          <Button size="small" variant="ghost" onClick={onChangeKind}>
            Change
          </Button>
        )}
      </div>

      <Group title="Details">
        <FormField label="Name" error={errors.name}>
          <TextInput
            ref={nameRef}
            value={draft.name}
            onChange={(event) => update({ name: event.currentTarget.value })}
            placeholder="Stripe live secret"
            autoComplete="off"
          />
        </FormField>
        <ProviderField draft={draft} setDraft={setDraft} def={def} />
        <div className="flex flex-col gap-1.5">
          <span className="text-callout font-medium text-secondary">Tags</span>
          <TagPicker
            label="Tags"
            value={draft.tags}
            tags={[...vault.tags, ...draft.newTags]}
            onChange={(tags) => update({ tags })}
            onCreate={(tag) => setDraft((d) => ({ ...d, newTags: [...d.newTags, tag] }))}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-callout font-medium text-secondary">Environment</span>
          <Segmented<EnvironmentChoice>
            label="Environment"
            value={draft.environment}
            onChange={(environment) => update({ environment })}
            options={[
              { value: 'none', label: 'None' },
              ...ENVIRONMENTS.map((e) => ({ value: e, label: ENVIRONMENT_LABELS[e] })),
            ]}
            className="max-w-full self-start overflow-x-auto"
          />
        </div>
      </Group>

      <Group title="Values">
        {any ? (
          <FieldRows draft={draft} setDraft={setDraft} errors={errors} />
        ) : (
          (def?.fields ?? []).map((field) => {
            const set = (value: string) =>
              setDraft((d) => ({ ...d, fields: { ...d.fields, [field.key]: value } }));
            const value = draft.fields[field.key] ?? '';
            return GENERATED_FIELDS[draft.kind] === field.key ? (
              <PasswordField
                key={field.key}
                label={field.label}
                value={value}
                onChange={set}
                error={errors[`field:${field.key}`]}
              />
            ) : (
              <FormField key={field.key} label={field.label} error={errors[`field:${field.key}`]}>
                <SecretInput
                  label={field.label}
                  secret={field.secret}
                  multiline={field.multiline}
                  value={value}
                  onChange={set}
                />
              </FormField>
            );
          })
        )}
        {!any && def?.fields.length === 0 && (
          <p className="text-secondary">This kind keeps its secret in files.</p>
        )}
      </Group>

      {def?.files && <FilesField draft={draft} setDraft={setDraft} def={def} onUpload={onUpload} />}

      {(showExpiry || showRotation) && (
        <Group
          title={
            showExpiry && showRotation ? 'Expiry and rotation' : showExpiry ? 'Expiry' : 'Rotation'
          }
        >
          {showExpiry && (
            <ExpiryField
              draft={draft}
              update={update}
              def={def}
              custom={custom}
              read={read}
              setRead={setRead}
              error={errors.expiry}
            />
          )}
          {showRotation && (
            <div className="flex flex-wrap items-center gap-3">
              <Switch
                checked={draft.rotate}
                onChange={(rotate) => update({ rotate })}
                label="Remind me to rotate"
              />
              <span className="text-primary">Remind me to rotate</span>
              {draft.rotate && (
                <Select
                  label="Rotation interval"
                  value={draft.rotateDays}
                  onChange={(rotateDays) => update({ rotateDays })}
                  options={ROTATION_DAYS.map((days) => ({
                    value: String(days),
                    label: `Every ${days} days`,
                  }))}
                  className="ml-auto"
                />
              )}
            </div>
          )}
        </Group>
      )}

      {showEnv && (
        <EnvField draft={draft} update={update} def={def} custom={custom} errors={errors} />
      )}

      <Group title="Notes">
        <FormField label="Notes">
          <TextArea
            aria-label="Notes"
            rows={3}
            value={draft.notes}
            onChange={(event) => update({ notes: event.currentTarget.value })}
            placeholder="Where it’s used, who to ask"
          />
        </FormField>
      </Group>
    </div>
  );
}

/**
 * A value input that hides secrets until shown. Single-line secrets are password
 * inputs that password managers are told to ignore; multi-line ones (PEM blocks)
 * are masked with `-webkit-text-security`, as a text area has no password type.
 */
function SecretInput({
  label,
  secret,
  multiline,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  secret: boolean;
  multiline?: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const [shown, setShown] = useState(false);
  const hidden = secret && !shown;
  const common = {
    value,
    placeholder,
    autoComplete: 'off',
    spellCheck: false,
    'aria-label': label,
    'data-1p-ignore': true,
    'data-lpignore': 'true',
    'data-bwignore': true,
  } as const;
  return (
    <div className="flex items-start gap-1">
      {multiline ? (
        <TextArea
          {...common}
          rows={4}
          onChange={(event) => onChange(event.currentTarget.value)}
          className={cn('value text-callout', hidden && '[-webkit-text-security:disc]')}
        />
      ) : (
        <TextInput
          {...common}
          type={hidden ? 'password' : 'text'}
          onChange={(event) => onChange(event.currentTarget.value)}
          className="value"
        />
      )}
      {secret && (
        <IconButton
          icon={shown ? ViewOffIcon : ViewIcon}
          label={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={shown}
          onClick={() => setShown((s) => !s)}
          className="mt-px shrink-0"
        />
      )}
    </div>
  );
}

/** The field a kind's password generator fills: the Password kind's, and a login's. */
const GENERATED_FIELDS: Readonly<Record<string, string>> = {
  password: 'password',
  login: 'password',
};

const STRENGTH_TONES: Record<StrengthLabel, string> = {
  Weak: 'text-danger',
  Fair: 'text-warning-text',
  Strong: 'text-good',
  'Very strong': 'text-good',
};

/**
 * A password field with the generator under a Generate button, and a strength line for
 * whatever it holds. Using a generated password fills the field and closes the generator.
 */
function PasswordField({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  const [generating, setGenerating] = useState(false);
  // A generated password is rated by how it was made (a passphrase's words, not its letters).
  const [generated, setGenerated] = useState<{ value: string; options: PasswordOptions }>();
  const strength = value
    ? estimateStrength(value, generated?.value === value ? generated.options : undefined)
    : undefined;
  return (
    <div className="flex flex-col gap-2">
      <FormField label={label} error={error}>
        <SecretInput label={label} secret value={value} onChange={onChange} />
      </FormField>
      <div className="-mt-1 flex min-h-(--size-button-small-height) items-center justify-between gap-2">
        <p className="tabular text-caption text-secondary" aria-live="polite">
          {strength && (
            <>
              <span className={STRENGTH_TONES[strength.label]}>{strength.label}</span>
              {` · about ${Math.round(strength.bits)} bits`}
            </>
          )}
        </p>
        <Button
          size="small"
          variant="ghost"
          icon={MagicWand01Icon}
          aria-expanded={generating}
          onClick={() => setGenerating((g) => !g)}
        >
          {generating ? 'Close generator' : 'Generate'}
        </Button>
      </div>
      {generating && (
        <PasswordGenerator
          onUse={(password, options) => {
            onChange(password);
            setGenerated({ value: password, options });
            setGenerating(false);
          }}
        />
      )}
    </div>
  );
}

/** Free key and value rows, for `.env` bundles and kinds this build doesn't know. */
// @action credential.rows
function FieldRows({
  draft,
  setDraft,
  errors,
}: {
  draft: Draft;
  setDraft: (change: (draft: Draft) => Draft) => void;
  errors: Errors;
}) {
  // The row just added by the button, so its name field takes focus.
  const [added, setAdded] = useState<string>();
  const setRow = (id: string, patch: Partial<FieldRow>) =>
    setDraft((d) => ({
      ...d,
      rows: d.rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    }));
  /** Pasting several `KEY=value` lines into a name splits them into rows. */
  const pasteDotenv = (id: string, text: string): boolean => {
    if (!text.includes('=')) return false;
    const entries = parseDotenv(text);
    if (entries.length === 0) return false;
    const pasted = entries.map((e) => ({ id: newId(), key: e.key, value: e.value }));
    // The pasted-over row may unmount, so focus moves to the last pasted one.
    setAdded(pasted.at(-1)?.id);
    setDraft((d) => {
      const at = d.rows.findIndex((r) => r.id === id);
      const target = d.rows[at];
      // An empty row is replaced; one with content keeps it and the pasted rows follow.
      const keep = target && (target.key || target.value) ? [target] : [];
      return { ...d, rows: [...d.rows.slice(0, at), ...keep, ...pasted, ...d.rows.slice(at + 1)] };
    });
    return true;
  };
  return (
    <div className="flex flex-col gap-2">
      {draft.rows.map((row, i) => {
        const error = errors[`row:${row.id}`];
        return (
          <div key={row.id} className="flex flex-col gap-1">
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-start gap-2 max-md:grid-cols-[minmax(0,1fr)_auto]">
              <TextInput
                value={row.key}
                onChange={(event) => setRow(row.id, { key: event.currentTarget.value })}
                onPaste={(event) => {
                  if (pasteDotenv(row.id, event.clipboardData.getData('text'))) {
                    event.preventDefault();
                  }
                }}
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- follows the Add value press
                autoFocus={row.id === added}
                placeholder="NAME"
                aria-label={`Name ${i + 1}`}
                aria-invalid={error ? true : undefined}
                autoComplete="off"
                spellCheck={false}
                className={cn('value', error && 'border-danger')}
              />
              <div className="max-md:order-last max-md:col-span-2">
                <SecretInput
                  label={row.key ? `${row.key} value` : `Value ${i + 1}`}
                  secret
                  value={row.value}
                  onChange={(value) => setRow(row.id, { value })}
                />
              </div>
              <IconButton
                icon={Cancel01Icon}
                label={`Remove ${row.key || `row ${i + 1}`}`}
                onClick={() =>
                  setDraft((d) => ({ ...d, rows: d.rows.filter((r) => r.id !== row.id) }))
                }
              />
            </div>
            {error && <p className="text-caption text-danger">{error}</p>}
          </div>
        );
      })}
      <Button
        size="small"
        variant="ghost"
        icon={Add01Icon}
        className="self-start"
        onClick={() => {
          const id = newId();
          setAdded(id);
          setDraft((d) => ({ ...d, rows: [...d.rows, { id, key: '', value: '' }] }));
        }}
      >
        Add value
      </Button>
    </div>
  );
}

interface ProviderOption {
  value: string;
  label: string;
  providerId: string;
  credentialId: string;
}

/**
 * Who issued it, from the provider credentials stored as this kind. Choosing one
 * names it (when the name is empty or still the last suggestion) and gives the
 * main value its env name through `envNames`.
 */
// @action credential.provider
function ProviderField({
  draft,
  setDraft,
  def,
}: {
  draft: Draft;
  setDraft: (change: (draft: Draft) => Draft) => void;
  def: KindDef | undefined;
}) {
  const inputId = useId();
  const groups = useMemo(() => {
    const byProvider = new Map<string, { value: string; items: ProviderOption[] }>();
    const add = (
      providerId: string,
      providerName: string,
      credentialId: string,
      credentialLabel: string,
    ) => {
      const group = byProvider.get(providerId) ?? { value: providerName, items: [] };
      group.items.push({
        value: `${providerId}/${credentialId}`,
        label: `${providerName} ${lowerFirst(credentialLabel)}`,
        providerId,
        credentialId,
      });
      byProvider.set(providerId, group);
    };
    if (def && !def.customId) {
      for (const { provider: p, credential: c } of credentialsWithShape(def.id))
        add(p.id, p.name, c.id, c.label);
    }
    // A provider saved earlier stays choosable even if the catalog no longer lists it for this kind.
    if (
      draft.provider &&
      draft.providerCredential &&
      !byProvider
        .get(draft.provider)
        ?.items.some((o) => o.credentialId === draft.providerCredential)
    ) {
      const p = provider(draft.provider);
      const c = providerCredential(draft.provider, draft.providerCredential);
      add(
        draft.provider,
        p?.name ?? draft.provider,
        draft.providerCredential,
        c?.label ?? draft.providerCredential,
      );
    }
    return [...byProvider.values()].toSorted((a, b) => a.value.localeCompare(b.value));
  }, [def, draft.provider, draft.providerCredential]);

  if (groups.length === 0) return null;
  const selected =
    groups
      .flatMap((g) => g.items)
      .find(
        (o) => o.providerId === draft.provider && o.credentialId === draft.providerCredential,
      ) ?? null;

  function choose(option: ProviderOption | null) {
    setDraft((d) => {
      const previous =
        d.provider && d.providerCredential
          ? groups
              .flatMap((g) => g.items)
              .find((o) => o.providerId === d.provider && o.credentialId === d.providerCredential)
          : undefined;
      const suggestible = !d.name.trim() || d.name === previous?.label;
      const next: Draft = {
        ...d,
        provider: option?.providerId,
        providerCredential: option?.credentialId,
      };
      if (option && suggestible) next.name = option.label;
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="text-callout font-medium text-secondary">
        Provider
      </label>
      <Combobox.Root<ProviderOption>
        items={groups}
        value={selected}
        onValueChange={(option) => choose(option)}
        itemToStringLabel={(option) => option.label}
        isItemEqualToValue={(a, b) => a.value === b.value}
        autoHighlight
      >
        <Combobox.InputGroup className="relative">
          <Combobox.Input
            id={inputId}
            placeholder="Search providers"
            className={cn(FIELD_CLASSES, 'pr-16')}
          />
          <div className="absolute inset-y-0 right-1 flex items-center">
            {selected && (
              <Combobox.Clear
                aria-label="Clear provider"
                className="pressable relative flex size-6 items-center justify-center rounded-sm text-secondary hover:bg-card hover:text-primary before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
              >
                <Icon icon={Cancel01Icon} size="row" />
              </Combobox.Clear>
            )}
            <Combobox.Trigger
              aria-label="Show providers"
              className="pressable relative flex size-6 items-center justify-center rounded-sm text-secondary hover:bg-card hover:text-primary before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
            >
              <Icon icon={ArrowDown01Icon} size="row" />
            </Combobox.Trigger>
          </div>
        </Combobox.InputGroup>
        <Combobox.Portal>
          <Combobox.Positioner sideOffset={4} className="z-50">
            <Combobox.Popup className="popup w-(--anchor-width) max-w-(--available-width) rounded-menu border border-hairline bg-menu p-1 shadow-menu outline-none">
              <Combobox.Empty>
                <p className="px-2.5 py-3 text-secondary">No provider matches.</p>
              </Combobox.Empty>
              <Combobox.List className="max-h-[min(calc(var(--size-select-row-height)*9),var(--available-height))] overflow-y-auto overscroll-contain outline-none">
                {(group: { value: string; items: ProviderOption[] }) => (
                  <Combobox.Group key={group.value} items={group.items}>
                    <Combobox.GroupLabel className="px-2.5 pt-2 pb-1 text-caption font-medium text-secondary">
                      {group.value}
                    </Combobox.GroupLabel>
                    <Combobox.Collection>
                      {(option: ProviderOption) => (
                        <Combobox.Item
                          key={option.value}
                          value={option}
                          className="flex h-(--size-select-row-height) cursor-default items-center gap-(--size-select-row-icon-gap) rounded-(--keys-radius-menu-row) px-(--size-select-row-padding-x) text-body text-primary outline-none data-highlighted:bg-highlight max-md:h-(--size-touch-target)"
                        >
                          <span className="flex w-(--size-select-check-slot) justify-center">
                            <Combobox.ItemIndicator>
                              <Icon icon={Tick02Icon} size="row" />
                            </Combobox.ItemIndicator>
                          </span>
                          {option.label}
                        </Combobox.Item>
                      )}
                    </Combobox.Collection>
                  </Combobox.Group>
                )}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
    </div>
  );
}

/** Attached files: dropped or picked, encrypted and stored right away, so saving stays quick. */
// @action file.remove
function FilesField({
  draft,
  setDraft,
  def,
  onUpload,
}: {
  draft: Draft;
  setDraft: (change: (draft: Draft) => Draft) => void;
  def: KindDef;
  onUpload: (delta: number) => void;
}) {
  const { session } = useSession();
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<string[]>([]);
  /** Files that couldn't be stored, named in the group rather than in a toast over the sheet. */
  const [failed, setFailed] = useState<string[]>([]);
  /** The file whose name is being edited in place. */
  const [renaming, setRenaming] = useState<string>();
  const files = Object.entries(draft.files);

  async function add(list: FileList | null) {
    await Promise.all(Array.from(list ?? []).map((file) => addOne(file)));
  }

  // @action file.attach
  // @action file.replace
  // @action file.apple-key-id
  async function addOne(file: File) {
    onUpload(1);
    setFailed((f) => f.filter((name) => name !== file.name));
    setBusy((b) => [...b, file.name]);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const id = await session.putFile(bytes);
      fileBytes.set(id, bytes);
      const ref: FileRef = file.type
        ? { id, size: bytes.byteLength, type: file.type }
        : { id, size: bytes.byteLength };
      const appleKeyId = appleKeyIdFromFileName(file.name);
      setDraft((d) => ({
        ...d,
        files: { ...d.files, [file.name]: ref },
        // Apple names its keys after their id; fill Key ID when it's still empty.
        fields:
          appleKeyId && d.kind === 'apple.p8' && !d.fields.key_id
            ? { ...d.fields, key_id: appleKeyId }
            : d.fields,
      }));
    } catch {
      setFailed((f) => [...f, file.name]);
    } finally {
      onUpload(-1);
      setBusy((b) => b.filter((name) => name !== file.name));
    }
  }

  return (
    <Group title="Files">
      {failed.length > 0 && (
        <p role="alert" className="text-callout text-danger">
          Couldn’t add {failed.join(', ')}. Try again.
        </p>
      )}
      {files.length > 0 && (
        <ul className="flex flex-col divide-y divide-hairline rounded-card bg-card">
          {files.map(([name, file]) => (
            <li key={name} className="flex items-center gap-3 py-1.5 pr-1.5 pl-3">
              <Icon icon={File01Icon} size="large" className="text-secondary" />
              {renaming === name ? (
                <FileNameInput
                  name={name}
                  files={draft.files}
                  onRename={(next) => {
                    setDraft((d) => ({ ...d, ...renameFile(d, name, next) }));
                    setRenaming(undefined);
                  }}
                  onCancel={() => setRenaming(undefined)}
                />
              ) : (
                <span className="value min-w-0 flex-1 truncate text-primary">{name}</span>
              )}
              <span className="tabular text-caption text-secondary">{formatBytes(file.size)}</span>
              {renaming !== name && (
                <IconButton
                  icon={PencilEdit01Icon}
                  label={`Rename ${name}`}
                  onClick={() => setRenaming(name)}
                />
              )}
              <IconButton
                icon={Delete02Icon}
                label={`Remove ${name}`}
                onClick={() => setDraft((d) => ({ ...d, ...removeFile(d, name) }))}
              />
            </li>
          ))}
        </ul>
      )}
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          void add(event.dataTransfer.files);
        }}
        className={cn(
          'flex flex-col items-center gap-2 rounded-card border border-dashed border-boundary px-4 py-5 text-center transition-colors duration-(--motion-duration-hover)',
          over && 'border-action bg-highlight',
        )}
      >
        <Icon icon={Upload01Icon} size="large" className="text-secondary" />
        <p className="text-secondary">
          {busy.length > 0 ? `Encrypting ${busy.join(', ')}…` : def.filesHint || 'Drop files here.'}
        </p>
        <Button size="small" onClick={() => inputRef.current?.click()} disabled={busy.length > 0}>
          Choose files
        </Button>
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          aria-label="Choose files"
          onChange={(event) => {
            void add(event.currentTarget.files);
            event.currentTarget.value = '';
          }}
        />
      </div>
    </Group>
  );
}

/**
 * Bytes of files added or read in this editor, by object id, so reading an expiry
 * date doesn't fetch and decrypt the same file twice. Plaintext stays in memory
 * only, as the rules require; it's dropped when the page goes.
 */
const fileBytes = new Map<string, Uint8Array>();

/** No expiry, a date by hand, or a date read from the credential itself. */
// @action credential.expiry.read
function ExpiryField({
  draft,
  update,
  def,
  custom,
  read,
  setRead,
  error,
}: {
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
  def: KindDef | undefined;
  custom: readonly CustomKind[];
  read: ReadState;
  setRead: (state: ReadState) => void;
  error?: string;
}) {
  const { session } = useSession();
  const readable = readSource(def) !== undefined;
  const [nonce, setNonce] = useState(0);
  const lastRead = useRef<string | undefined>(
    read.status === 'done' ? contentKey(draft, 0) : undefined,
  );
  const key = contentKey(draft, nonce);
  const { kind: kindId, files } = draft;
  const fields = useMemo(() => savedFields(draft, def), [draft, def]);

  useEffect(() => {
    if (draft.expiry !== 'read' || key === lastRead.current) return undefined;
    let cancelled = false;
    setRead({ status: 'reading' });
    const timer = setTimeout(() => {
      void (async () => {
        let result: ExpiryResult;
        try {
          const bytes: Record<string, Uint8Array> = {};
          await Promise.all(
            Object.entries(files).map(async ([name, ref]) => {
              let data = fileBytes.get(ref.id);
              if (!data) {
                data = await session.readFile(ref.id);
                fileBytes.set(ref.id, data);
              }
              bytes[name] = data;
            }),
          );
          // Loaded on first use: certificate parsing is the biggest part of the app.
          const { readExpiry } = await import('@/core/expiry');
          result = await readExpiry(kindId, fields, bytes, custom);
        } catch {
          result = {
            ok: false,
            reason: 'not-readable',
            message: 'Keys couldn’t open the files. Try again.',
          };
        }
        if (!cancelled) {
          lastRead.current = key;
          setRead({ status: 'done', result });
        }
      })();
    }, EXPIRY_READ_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft.expiry, key, kindId, files, fields, custom, session, setRead]);

  const modes: { value: ExpiryMode; label: string }[] = [
    { value: 'none', label: 'None' },
    { value: 'date', label: 'Date' },
    ...(readable || draft.expiry === 'read'
      ? [{ value: 'read' as const, label: 'Read from the credential' }]
      : []),
  ];

  return (
    <div className="flex flex-col gap-2">
      <Segmented<ExpiryMode>
        label="Expiry"
        value={draft.expiry}
        onChange={(expiry) => update({ expiry })}
        options={modes}
        className="max-w-full self-start overflow-x-auto"
      />
      {draft.expiry === 'date' && (
        <FormField label="Expires on" error={error}>
          <TextInput
            type="date"
            value={draft.expiryDate}
            onChange={(event) => update({ expiryDate: event.currentTarget.value })}
            className="tabular self-start"
          />
        </FormField>
      )}
      {draft.expiry === 'read' && (
        <div className="flex items-center gap-3 rounded-card bg-card px-3 py-2" aria-live="polite">
          <p
            className={cn(
              'min-w-0 flex-1',
              read.status === 'done' && !read.result.ok && read.result.reason !== 'never'
                ? 'text-danger'
                : 'text-primary',
            )}
          >
            {read.status !== 'done'
              ? 'Reading…'
              : read.result.ok
                ? `Expires ${formatDate(read.result.date.toISOString())}.`
                : read.result.message}
          </p>
          <Button
            size="small"
            variant="ghost"
            disabled={read.status === 'reading'}
            onClick={() => setNonce((n) => n + 1)}
          >
            Read again
          </Button>
        </div>
      )}
    </div>
  );
}

/** What the expiry is read from; a change means the date must be read again. */
function contentKey(draft: Draft, nonce: number): string {
  return JSON.stringify([
    draft.kind,
    draft.fields,
    draft.rows.map((r) => [r.key, r.value]),
    Object.values(draft.files).map((f) => f.id),
    nonce,
  ]);
}

/**
 * Env name overrides per field and file. The placeholder is the name Keys would
 * use anyway, worked out as if every field were filled, so it shows before the
 * value is typed.
 */
// @action file.env-name
// @action env-name.set
function EnvField({
  draft,
  update,
  def,
  custom,
  errors,
}: {
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
  def: KindDef | undefined;
  custom: readonly CustomKind[];
  errors: Errors;
}) {
  const keys = envKeys(draft, def);
  const defaults = useMemo(() => {
    const filled: Record<string, string> = {};
    for (const field of def?.fields ?? []) filled[field.key] = 'x';
    const probe: CredentialVersion = {
      versionId: '',
      parents: [],
      createdAt: '',
      kind: draft.kind,
      name: draft.name,
      provider: draft.provider,
      providerCredential: draft.providerCredential,
      tags: [],
      notes: '',
      fields: filled,
      files: draft.files,
      env: {},
    };
    return new Map(envNames(probe, custom).map((n) => [n.field, n.name]));
  }, [def, draft.kind, draft.name, draft.provider, draft.providerCredential, draft.files, custom]);

  return (
    <Group title="Environment variables">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-start gap-x-3 gap-y-2">
        {keys.map(({ key, label }) => {
          const error = errors[`env:${key}`];
          return (
            <div key={key} className="contents">
              <span
                className={cn(
                  'truncate pt-1.5 text-callout text-secondary',
                  key.startsWith(FILE_ENV_PREFIX) && 'value',
                )}
              >
                {label}
              </span>
              <div className="flex flex-col gap-1">
                <TextInput
                  value={draft.env[key] ?? ''}
                  onChange={(event) => {
                    const { [key]: _old, ...rest } = draft.env;
                    const typed = event.currentTarget.value;
                    update({ env: typed ? { ...rest, [key]: typed } : rest });
                  }}
                  placeholder={
                    draft.env[key] === ENV_OFF
                      ? 'Not exported'
                      : (defaults.get(key) ?? 'Not exported')
                  }
                  aria-label={`Env name for ${label}`}
                  aria-invalid={error ? true : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  className={cn('value text-callout', error && 'border-danger')}
                />
                {error && <p className="text-caption text-danger">{error}</p>}
              </div>
            </div>
          );
        })}
      </div>
    </Group>
  );
}
