import {
  ArrowLeft01Icon,
  HistoryIcon,
  Copy01Icon,
  Delete02Icon,
  Download01Icon,
  File01Icon,
  GitCompareIcon,
  LinkSquare02Icon,
  MoreHorizontalIcon,
  PencilEdit01Icon,
  RefreshIcon,
} from '@hugeicons/core-free-icons';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { envNames, toDotenv } from '@/core/env';
import { filePasswordFields, kind, kindLabel, warningDaysFor } from '@/core/kinds';
import { appendVersion, currentVersion, hasConflict } from '@/core/merge';
import type { CredentialVersion } from '@/core/model';
import { lowerFirst, provider, providerCredential } from '@/core/providers';
import { calendarDaysFrom, lastChanged, tagsOf } from '@/core/select';
import { copyPlain, copySecret } from '@/lib/clipboard';
import { useNow } from '@/lib/now';
import { Button, IconButton } from '@/ui/button';
import { Confirm } from '@/ui/dialog';
import { EmptyState } from '@/ui/empty-state';
import { Icon } from '@/ui/icon';
import { Kbd } from '@/ui/kbd';
import { Menu } from '@/ui/menu';
import { MiddleTruncate } from '@/ui/middle-truncate';
import { SecretValue } from '@/ui/secret-value';
import { EnvironmentTag, Tag } from '@/ui/tag';
import { useSession } from '@/vault/react';

import { CredentialGlyph } from '../kind-glyph';
import { ExpiryTag } from '../list/expiry-tag';
import { TagChip } from '../tags/tag-visuals';
import { setUi } from '../ui-state';
import { useReadOnly, useSecretKeys, useVault } from '../vault-hooks';
import { everyDays, formatBytes, formatDate, relativeDays } from './format';
import { TotpCode } from './totp-code';

/** A file name's end always shows: the extension and a version or date suffix. */
const FILE_NAME_TAIL = 12;

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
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

function Row({
  label,
  children,
  aside,
}: {
  label: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-4 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-callout text-secondary">{label}</span>
        {aside}
      </div>
      {children}
    </div>
  );
}

/** One credential: its values (hidden), files, env names, expiry, rotation and notes. */
// @action credential.show
// @action credential.notes.read
// @action credential.copy-name
export function CredentialDetail({ id }: { id: string }) {
  const vault = useVault();
  const readOnly = useReadOnly();
  const { session } = useSession();
  const navigate = useNavigate();
  const secretKeys = useSecretKeys(vault);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const now = useNow();
  const credential = vault.credentials[id];

  if (!credential) {
    return (
      <EmptyState icon={File01Icon} title="This credential isn’t here">
        It may have been deleted on another device.
      </EmptyState>
    );
  }

  const v = currentVersion(credential);
  const def = kind(v.kind, vault.customKinds);
  const prov = v.provider ? provider(v.provider) : undefined;
  const provCred =
    v.provider && v.providerCredential
      ? providerCredential(v.provider, v.providerCredential)
      : undefined;
  const tags = tagsOf(v, vault.tags);
  const clear = vault.settings.clipboardClearSeconds;
  const env = envNames(v);
  const conflict = hasConflict(credential);
  const filled =
    def?.fields.filter((f) => v.fields[f.key] !== undefined && v.fields[f.key] !== '') ?? [];
  // A keystore's passwords, a .p12's password, a key's passphrase: shown with the file.
  const hasFiles = Object.keys(v.files).length > 0;
  const withFile = hasFiles ? filePasswordFields(v.kind) : [];
  const fileFields = filled.filter((f) => withFile.includes(f.key));
  const knownFields = filled.filter((f) => !withFile.includes(f.key));
  const extraKeys = Object.keys(v.fields).filter(
    (key) => !def?.fields.some((f) => f.key === key) && v.fields[key] !== '',
  );
  const totpField = def?.capabilities.includes('totp')
    ? knownFields.find((f) => f.key === 'totp' || f.key === 'seed')
    : undefined;
  const expiresInDays = v.expiresAt ? calendarDaysFrom(now, v.expiresAt) : undefined;
  const changedAt = lastChanged(credential, (key) => secretKeys(v.kind, key));
  const rotateUrl = provCred?.rotateUrl ?? prov?.console;

  // @action credential.delete
  // @action credential.restore
  async function remove(deleted: boolean) {
    try {
      await session.save((draft) => {
        const target = draft.credentials[id];
        if (!target) return;
        appendVersion(target, { ...currentVersion(target), deleted });
      });
    } catch {
      toast.error(`Couldn’t ${deleted ? 'delete' : 'restore'} ${v.name}. Try again.`);
      return;
    }
    toast.success(deleted ? `${v.name} deleted` : `${v.name} restored`, {
      action: deleted ? { label: 'Undo', onClick: () => void remove(false) } : undefined,
    });
  }

  // @action file.download
  async function downloadFile(name: string, fileId: string, type?: string) {
    try {
      const bytes = await session.readFile(fileId);
      const url = URL.createObjectURL(
        new Blob([bytes.slice().buffer], { type: type ?? 'application/octet-stream' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error(`Couldn’t download ${name}.`);
    }
  }

  // @action dotenv.one
  function copyDotenv() {
    const entries = env
      .map(({ field, name }) => ({ key: name, value: v.fields[field] ?? '' }))
      .filter((e) => e.value !== '');
    void copySecret(toDotenv(entries), '.env lines', clear);
  }

  return (
    <article className="mx-auto flex w-full max-w-(--keys-detail-max) flex-col gap-6 px-6 pt-5 pb-12 max-md:px-4 max-md:pt-[max(env(safe-area-inset-top),var(--space-m))]">
      <div className="flex items-center justify-between gap-2">
        <Link
          to="/"
          search={(prev) => prev}
          className="pressable -ml-2 flex items-center gap-1 rounded-control px-2 py-1 text-link md:hidden"
        >
          <Icon icon={ArrowLeft01Icon} size="large" />
          Back
        </Link>
        <span className="max-md:hidden" />
        <div className="flex items-center gap-1">
          {v.deleted ? (
            <Button icon={RefreshIcon} disabled={readOnly} onClick={() => void remove(false)}>
              Restore
            </Button>
          ) : (
            <Button
              icon={PencilEdit01Icon}
              disabled={readOnly}
              onClick={() => setUi({ editor: { mode: 'edit', id } })}
            >
              Edit
            </Button>
          )}
          <IconButton icon={HistoryIcon} label="History" onClick={() => setUi({ history: id })} />
          <Menu
            trigger={<IconButton icon={MoreHorizontalIcon} label="More" tooltip={false} />}
            actions={[
              env.length > 0
                ? { label: 'Copy as .env', icon: Copy01Icon, onSelect: copyDotenv }
                : null,
              // @action credential.open-provider
              rotateUrl
                ? {
                    label: `Open ${prov?.name ?? 'provider'}`,
                    icon: LinkSquare02Icon,
                    onSelect: () => window.open(rotateUrl, '_blank', 'noopener,noreferrer'),
                  }
                : null,
              null,
              v.deleted
                ? {
                    label: 'Restore',
                    icon: RefreshIcon,
                    disabled: readOnly,
                    onSelect: () => void remove(false),
                  }
                : {
                    label: 'Delete',
                    disabled: readOnly,
                    icon: Delete02Icon,
                    danger: true,
                    onSelect: () => setConfirmDelete(true),
                  },
            ].filter(
              (a, i, all) => a !== null || (i > 0 && all[i - 1] !== null && i < all.length - 1),
            )}
          />
        </div>
      </div>

      <header className="flex items-start gap-4">
        <CredentialGlyph version={v} customKinds={vault.customKinds} size="large" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 className="text-window font-semibold leading-heading text-balance text-primary [overflow-wrap:anywhere]">
            {v.name}
          </h1>
          <p className="text-pretty text-secondary">
            {[
              provCred ? `${prov?.name} ${lowerFirst(provCred.label)}` : prov?.name,
              kindLabel(v.kind, vault.customKinds),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {v.deleted && <Tag tone="danger">Deleted</Tag>}
            {v.environment && <EnvironmentTag environment={v.environment} />}
            <ExpiryTag
              days={expiresInDays}
              warningDays={warningDaysFor(
                v.kind,
                vault.settings.expiryWarningDays,
                vault.customKinds,
              )}
            />
            {tags.map((tag) => (
              <Link
                key={tag.id}
                to="/"
                search={{ tags: [tag.id] }}
                className="pressable max-w-full rounded-xs"
                aria-label={`Show ${tag.name}`}
              >
                <TagChip tag={tag} className="hover:brightness-95" />
              </Link>
            ))}
          </div>
        </div>
      </header>

      {conflict && (
        <div className="flex items-center gap-3 rounded-card bg-warning-fill px-4 py-3 text-warning-text">
          <Icon icon={GitCompareIcon} size="large" />
          <p className="flex-1 text-pretty">
            Edited in two places. Keys kept both. Pick the one to keep.
          </p>
          <Button size="small" onClick={() => setUi({ history: id })}>
            Compare
          </Button>
        </div>
      )}

      {totpField && v.fields[totpField.key] && (
        <TotpCode seed={v.fields[totpField.key] ?? ''} clearAfterSeconds={clear} />
      )}

      {(knownFields.length > 0 || extraKeys.length > 0) && (
        <Section title="Values">
          {knownFields.map((field) => (
            <Row
              key={field.key}
              label={field.label}
              aside={<EnvName version={v} field={field.key} names={env} />}
            >
              <SecretValue
                value={v.fields[field.key] ?? ''}
                label={field.label}
                secret={field.secret}
                clearAfterSeconds={clear}
                block={field.multiline}
              />
            </Row>
          ))}
          {extraKeys.map((key) => (
            <Row key={key} label={key} aside={<EnvName version={v} field={key} names={env} />}>
              <SecretValue
                value={v.fields[key] ?? ''}
                label={key}
                secret={secretKeys(v.kind, key)}
                clearAfterSeconds={clear}
              />
            </Row>
          ))}
        </Section>
      )}

      {hasFiles && (
        <Section title={fileFields.length > 0 ? 'Files and passwords' : 'Files'}>
          {Object.entries(v.files).map(([name, file]) => (
            <div key={name} className="flex items-center gap-3 px-4 py-2.5">
              <Icon icon={File01Icon} size="large" className="text-secondary" />
              <MiddleTruncate
                text={name}
                tail={FILE_NAME_TAIL}
                className="value flex-1 text-primary"
              />
              <span className="tabular text-caption text-secondary">{formatBytes(file.size)}</span>
              <IconButton
                icon={Download01Icon}
                label={`Download ${name}`}
                onClick={() => void downloadFile(name, file.id, file.type)}
              />
            </div>
          ))}
          {fileFields.map((field) => (
            <Row
              key={field.key}
              label={field.label}
              aside={<EnvName version={v} field={field.key} names={env} />}
            >
              <SecretValue
                value={v.fields[field.key] ?? ''}
                label={field.label}
                secret={field.secret}
                clearAfterSeconds={clear}
              />
            </Row>
          ))}
        </Section>
      )}

      {(v.expiresAt || v.rotateEveryDays || rotateUrl) && (
        <Section title="Expiry and rotation">
          {v.expiresAt && (
            <Row label="Expires">
              <span className="text-primary">
                {formatDate(v.expiresAt)}{' '}
                <span className="text-secondary">({relativeDays(expiresInDays ?? 0)})</span>
              </span>
              {v.expiresSource && v.expiresSource !== 'manual' && (
                <span className="text-caption text-secondary">
                  Read from the{' '}
                  {v.expiresSource === 'jwt'
                    ? 'token'
                    : v.expiresSource === 'ssh-cert'
                      ? 'SSH certificate'
                      : v.expiresSource === 'gpg'
                        ? 'GPG key'
                        : 'certificate'}
                  .
                </span>
              )}
            </Row>
          )}
          <Row label="Last changed">
            <span className="text-primary">
              {formatDate(changedAt)}{' '}
              <span className="text-secondary">
                ({relativeDays(calendarDaysFrom(now, changedAt))})
              </span>
            </span>
            {v.rotateEveryDays && (
              <span className="text-caption text-secondary">
                Reminder {everyDays(v.rotateEveryDays)}.
              </span>
            )}
          </Row>
          {rotateUrl && (
            <div className="px-4 py-2.5">
              <a
                href={rotateUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-link hover:underline"
              >
                Rotate at {prov?.name ?? 'the provider'}
                <Icon icon={LinkSquare02Icon} size="row" />
              </a>
            </div>
          )}
        </Section>
      )}

      {env.length > 0 && (
        <Section
          title="Environment variables"
          action={
            <Button size="small" variant="ghost" icon={Copy01Icon} onClick={copyDotenv}>
              Copy as .env
            </Button>
          }
        >
          {env.map(({ field, name }) => (
            <div key={`${field}-${name}`} className="flex items-center gap-3 px-4 py-2">
              <button
                type="button"
                className="pressable value truncate text-primary hover:text-link active:text-link"
                onClick={() => void copyPlain(name, 'Name')}
              >
                {name}
              </button>
              <span className="flex-1 truncate text-right text-caption text-secondary">
                {def?.fields.find((f) => f.key === field)?.label ?? field}
              </span>
            </div>
          ))}
        </Section>
      )}

      {v.notes && (
        <Section title="Notes">
          <p className="px-4 py-3 whitespace-pre-wrap leading-reading text-primary [overflow-wrap:anywhere]">
            {v.notes}
          </p>
        </Section>
      )}

      <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-secondary">
        <span>Added {formatDate(credential.versions[0]?.createdAt ?? v.createdAt)}</span>
        <span>Updated {formatDate(v.createdAt)}</span>
        <button
          type="button"
          className="text-link hover:underline"
          onClick={() => setUi({ history: id })}
        >
          {credential.versions.length === 1
            ? '1 version'
            : `${credential.versions.length} versions`}
        </button>
        {v.importedFrom && <span>Imported from {v.importedFrom}</span>}
        {!v.deleted && !readOnly && (
          <span className="ml-auto hidden items-center gap-1 md:flex">
            <Kbd>E</Kbd> edit
          </span>
        )}
      </footer>

      <Confirm
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${v.name}?`}
        description="It moves to Recently deleted with its history. You can restore it there."
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          void remove(true);
          void navigate({ to: '/', search: (prev) => prev });
        }}
      />
      <EditShortcut id={id} enabled={!v.deleted && !readOnly} />
    </article>
  );
}

function EnvName({
  version,
  field,
  names,
}: {
  version: CredentialVersion;
  field: string;
  names: { field: string; name: string }[];
}) {
  const name = names.find((n) => n.field === field)?.name;
  if (!name || version.deleted) return null;
  return <span className="value truncate text-caption text-secondary">{name}</span>;
}

/** E opens the editor for the credential on screen (not while typing). */
function EditShortcut({ id, enabled }: { id: string; enabled: boolean }) {
  useEditShortcut(id, enabled);
  return null;
}

function useEditShortcut(id: string, enabled: boolean) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const { target } = event;
      const typing =
        target instanceof HTMLElement && target.closest('input, textarea, [contenteditable]');
      if (!enabled || event.metaKey || event.ctrlKey || event.altKey || typing) return;
      if (event.key.toLowerCase() === 'e') {
        event.preventDefault();
        setUi({ editor: { mode: 'edit', id, instant: true } });
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id, enabled]);
}
