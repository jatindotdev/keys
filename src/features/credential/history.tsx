import { Clock01Icon, GitCompareIcon } from '@hugeicons/core-free-icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { ENV_OFF, FILE_ENV_PREFIX } from '@/core/env';
import { kind, kindLabel, ENVIRONMENT_LABELS } from '@/core/kinds';
import { appendVersion, currentVersion, heads } from '@/core/merge';
import type { Credential, CredentialVersion, VaultDoc } from '@/core/model';
import { lowerFirst, providerCredential, providerName } from '@/core/providers';
import { cn } from '@/lib/cn';
import { Button } from '@/ui/button';
import { Checkbox } from '@/ui/checkbox';
import { Confirm, Sheet } from '@/ui/dialog';
import { EmptyState } from '@/ui/empty-state';
import { Icon } from '@/ui/icon';
import { SecretValue } from '@/ui/secret-value';
import { Tag } from '@/ui/tag';
import { useSession } from '@/vault/react';

import { setUi, useUi } from '../ui-state';
import { useSecretKeys, useVault } from '../vault-hooks';
import { everyDays, formatBytes, formatDate, formatDateTime } from './format';

/** How many versions can be compared at once: side by side. */
const COMPARE_COUNT = 2;

type VersionContent = Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'>;

/** A version's content without its identity, to append as a new version. */
function contentOf(v: CredentialVersion): VersionContent {
  const {
    versionId: _versionId,
    parents: _parents,
    createdAt: _createdAt,
    ...content
  } = structuredClone(v);
  return content;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether two versions hold the same content, ignoring when and from what they were made. */
function sameContent(a: CredentialVersion, b: CredentialVersion): boolean {
  return same(
    { ...contentOf(a), deleted: Boolean(a.deleted) },
    { ...contentOf(b), deleted: Boolean(b.deleted) },
  );
}

/** Newest first, ties broken by id so every device lists them alike. */
function newestFirst(c: Credential): CredentialVersion[] {
  return c.versions.toSorted(
    (a, b) =>
      Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.versionId < b.versionId ? 1 : -1),
  );
}

function closeHistory() {
  setUi({ history: undefined });
}

/**
 * A credential's history (opened through `useUi().history`): every version as a
 * timeline, side-by-side comparison, restore, and picking one of two heads after
 * an edit in two places. It keeps the last credential after closing so the sheet
 * animates out with its content.
 */
export function HistorySheet() {
  const { history } = useUi();
  const [shown, setShown] = useState<{ id?: string; count: number }>({ count: 0 });
  if (history && history !== shown.id) setShown({ id: history, count: shown.count + 1 });
  if (!shown.id) return null;
  return <HistoryBody key={shown.count} id={shown.id} open={Boolean(history)} />;
}

function HistoryBody({ id, open }: { id: string; open: boolean }) {
  const vault = useVault();
  const { session } = useSession();
  const [selected, setSelected] = useState<string[]>([]);
  const [restoring, setRestoring] = useState<CredentialVersion | undefined>();
  const credential = vault.credentials[id];

  if (!credential || credential.versions.length === 0) {
    return (
      <Sheet
        open={open}
        onOpenChange={(next) => !next && closeHistory()}
        title="History"
        width="wide"
      >
        <EmptyState icon={Clock01Icon} title="This credential isn’t here">
          It may have been deleted on another device.
        </EmptyState>
      </Sheet>
    );
  }

  const current = currentVersion(credential);
  const tips = heads(credential);
  const conflict = tips.length > 1;
  const versions = newestFirst(credential);
  const byId = new Map(credential.versions.map((v) => [v.versionId, v]));
  const compared = selected
    .map((versionId) => byId.get(versionId))
    .filter((v): v is CredentialVersion => v !== undefined)
    .toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  /**
   * Appends `content` as the newest version. Its parents are every head, so
   * restoring or keeping a version also settles an edit made in two places.
   */
  async function append(content: VersionContent, message: string) {
    try {
      await session.save((draft) => {
        const target = draft.credentials[id];
        if (!target) return;
        appendVersion(
          target,
          content,
          heads(target).map((v) => v.versionId),
        );
      });
      setSelected([]);
      toast.success(message);
    } catch {
      toast.error('Couldn’t save. Check your connection and try again.');
    }
  }

  function toggle(versionId: string, on: boolean) {
    setSelected((list) => {
      if (!on) return list.filter((x) => x !== versionId);
      // A third pick replaces the older pick, so comparing never needs an unpick first.
      return [...list, versionId].slice(-COMPARE_COUNT);
    });
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && closeHistory()}
      title={`History of ${current.name}`}
      description={
        credential.versions.length === 1
          ? '1 version.'
          : `${credential.versions.length} versions. Tick two to compare them.`
      }
      width="wide"
    >
      <div className="flex flex-col gap-6">
        {conflict && (
          <section
            className="flex flex-col gap-3 rounded-card bg-warning-fill p-4"
            aria-labelledby={`${id}-conflict`}
          >
            <div className="flex items-start gap-3 text-warning-text">
              <Icon icon={GitCompareIcon} size="large" className="mt-0.5" />
              <div className="flex flex-1 flex-col gap-0.5">
                <h3 id={`${id}-conflict`} className="font-semibold">
                  Edited in two places
                </h3>
                <p>Keys kept both. Pick the one to keep. The other stays in history.</p>
              </div>
              <Button
                size="small"
                onClick={() => setSelected(tips.slice(-COMPARE_COUNT).map((v) => v.versionId))}
              >
                Compare
              </Button>
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              {tips.map((tip) => (
                <div
                  key={tip.versionId}
                  className="flex flex-col gap-2 rounded-control bg-base p-3"
                >
                  <span className="tabular text-callout text-secondary">
                    {formatDateTime(tip.createdAt)}
                  </span>
                  <Changes version={tip} byId={byId} vault={vault} />
                  <Button
                    size="small"
                    variant="primary"
                    className="self-start"
                    onClick={() => void append(contentOf(tip), 'Kept that version')}
                  >
                    Keep this one
                  </Button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/*
          The comparison takes the timeline's place rather than landing above it, which pushed
          the timeline (and the box just ticked) down with a jump. Done brings the timeline back.
        */}
        {compared[0] && compared[1] ? (
          <Compare
            left={compared[0]}
            right={compared[1]}
            vault={vault}
            onClear={() => setSelected([])}
          />
        ) : (
          <ol className="flex flex-col" aria-label="Versions, newest first">
            {versions.map((v, i) => {
              const isCurrent = v.versionId === current.versionId;
              const isTip = conflict && tips.some((t) => t.versionId === v.versionId);
              const checked = selected.includes(v.versionId);
              return (
                <li key={v.versionId} className="flex gap-3">
                  <div className="flex w-4 flex-col items-center pt-3.5" aria-hidden>
                    <span
                      className={cn(
                        'size-2 shrink-0 rounded-pill',
                        isCurrent ? 'bg-action' : 'bg-boundary',
                      )}
                    />
                    {i < versions.length - 1 && <span className="mt-1 w-px flex-1 bg-hairline" />}
                  </div>
                  <div
                    className={cn(
                      'flex min-w-0 flex-1 flex-col gap-1.5 rounded-card px-3 py-2 mb-2',
                      checked && 'bg-card',
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <Checkbox
                        checked={checked}
                        onChange={(on) => toggle(v.versionId, on)}
                        label={`Compare version ${credential.versions.length - credential.versions.indexOf(v)} from ${formatDateTime(v.createdAt)}`}
                      />
                      <span className="font-medium text-primary">{title(v, byId)}</span>
                      {isCurrent && <Tag tone="accent">Current</Tag>}
                      {isTip && !isCurrent && <Tag tone="warning">Other edit</Tag>}
                      <span className="tabular ml-auto text-caption text-secondary">
                        {formatDateTime(v.createdAt)}
                      </span>
                    </div>
                    <Changes version={v} byId={byId} vault={vault} />
                    {!isCurrent && !v.deleted && !sameContent(v, current) && (
                      <Button
                        size="small"
                        variant="ghost"
                        className="-ml-(--size-button-small-padding-x) self-start"
                        onClick={() => setRestoring(v)}
                      >
                        Restore this version
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <Confirm
        open={restoring !== undefined}
        onOpenChange={(next) => !next && setRestoring(undefined)}
        title="Restore this version?"
        description={`A copy of the version from ${restoring ? formatDateTime(restoring.createdAt) : ''} becomes the newest. The current one stays in history.`}
        confirmLabel="Restore"
        onConfirm={() => {
          if (restoring)
            void append({ ...contentOf(restoring), deleted: false }, 'Version restored');
        }}
      />
    </Sheet>
  );
}

function title(v: CredentialVersion, byId: Map<string, CredentialVersion>): string {
  const parent = v.parents[0] ? byId.get(v.parents[0]) : undefined;
  if (v.parents.length === 0) return 'Created';
  if (v.parents.length > 1) return 'Kept one of two edits';
  if (v.deleted && !parent?.deleted) return 'Deleted';
  if (!v.deleted && parent?.deleted) return 'Restored';
  return 'Edited';
}

/** What a version changed from the one it was made from, in words. Secret values never appear. */
function describe(
  prev: CredentialVersion | undefined,
  v: CredentialVersion,
  vault: VaultDoc,
): string[] {
  const custom = vault.customKinds;
  const tagName = (id: string) => vault.tags.find((t) => t.id === id)?.name ?? 'a deleted tag';
  const list = (ids: string[]) => ids.map(tagName).join(', ');
  if (!prev) {
    return [`${kindLabel(v.kind, custom)}${v.tags.length ? ` in ${list(v.tags)}` : ''}.`];
  }
  const out: string[] = [];
  if (prev.name !== v.name) out.push(`Renamed from “${prev.name}” to “${v.name}”.`);
  if (prev.kind !== v.kind) out.push(`Kind changed to ${kindLabel(v.kind, custom)}.`);
  if (prev.provider !== v.provider || prev.providerCredential !== v.providerCredential) {
    out.push(v.provider ? `Provider set to ${providerLabel(v)}.` : 'Provider removed.');
  }
  const tagged = v.tags.filter((id) => !prev.tags.includes(id));
  const untagged = prev.tags.filter((id) => !v.tags.includes(id));
  if (tagged.length > 0) out.push(`Added to ${list(tagged)}.`);
  if (untagged.length > 0) out.push(`Removed from ${list(untagged)}.`);
  if (prev.environment !== v.environment) {
    out.push(
      v.environment
        ? `Environment set to ${ENVIRONMENT_LABELS[v.environment]}.`
        : 'Environment removed.',
    );
  }
  const def = kind(v.kind, custom);
  const fieldLabel = (key: string) => def?.fields.find((f) => f.key === key)?.label ?? key;
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const key of new Set([...Object.keys(prev.fields), ...Object.keys(v.fields)])) {
    const before = prev.fields[key];
    const after = v.fields[key];
    if (before === after) continue;
    if (!before) added.push(fieldLabel(key));
    else if (!after) removed.push(fieldLabel(key));
    else changed.push(fieldLabel(key));
  }
  if (changed.length) out.push(`Changed ${joinList(changed)}.`);
  if (added.length) out.push(`Added ${joinList(added)}.`);
  if (removed.length) out.push(`Removed ${joinList(removed)}.`);
  for (const name of new Set([...Object.keys(prev.files), ...Object.keys(v.files)])) {
    const before = prev.files[name];
    const after = v.files[name];
    if (before?.id === after?.id) continue;
    out.push(
      !before
        ? `Added the file ${name}.`
        : !after
          ? `Removed the file ${name}.`
          : `Replaced the file ${name}.`,
    );
  }
  if (prev.expiresAt !== v.expiresAt) {
    out.push(v.expiresAt ? `Expiry set to ${formatDate(v.expiresAt)}.` : 'Expiry removed.');
  }
  if (prev.rotateEveryDays !== v.rotateEveryDays) {
    out.push(
      v.rotateEveryDays
        ? `Rotation reminder ${everyDays(v.rotateEveryDays)}.`
        : 'Rotation reminder off.',
    );
  }
  if (!same(prev.env, v.env)) out.push('Env names changed.');
  if (prev.notes !== v.notes) out.push(v.notes ? 'Notes changed.' : 'Notes removed.');
  return out;
}

/** `a`, `a and b`, `a, b and c`. */
function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function providerLabel(v: CredentialVersion): string {
  if (!v.provider) return '';
  const credential = v.providerCredential
    ? providerCredential(v.provider, v.providerCredential)
    : undefined;
  return credential
    ? `${providerName(v.provider)} ${lowerFirst(credential.label)}`
    : providerName(v.provider);
}

function Changes({
  version,
  byId,
  vault,
}: {
  version: CredentialVersion;
  byId: Map<string, CredentialVersion>;
  vault: VaultDoc;
}) {
  const prev = version.parents[0] ? byId.get(version.parents[0]) : undefined;
  const lines = describe(prev, version, vault);
  // A delete or restore changes nothing else; its title already says what happened.
  if (lines.length === 0)
    return title(version, byId) === 'Edited' ? (
      <p className="text-callout text-secondary">No changes.</p>
    ) : null;
  return (
    <ul className="flex flex-col gap-0.5 text-callout text-secondary">
      {lines.map((line) => (
        <li key={line} className="[overflow-wrap:anywhere]">
          {line}
        </li>
      ))}
    </ul>
  );
}

/** Two versions field by field, older on the left; rows that differ are marked. Secret values stay hidden until shown. */
function Compare({
  left,
  right,
  vault,
  onClear,
}: {
  left: CredentialVersion;
  right: CredentialVersion;
  vault: VaultDoc;
  onClear: () => void;
}) {
  const secretKeys = useSecretKeys(vault);
  const [showAll, setShowAll] = useState(false);
  const root = useRef<HTMLElement>(null);
  // Ticked from far down a long timeline, the sheet would open the comparison scrolled past it.
  useEffect(() => root.current?.scrollIntoView({ block: 'nearest' }), []);
  const clear = vault.settings.clipboardClearSeconds;
  const custom = vault.customKinds;
  const tagNames = (v: CredentialVersion) =>
    v.tags.map((id) => vault.tags.find((t) => t.id === id)?.name ?? 'Deleted tag').join(', ');
  const def = kind(right.kind, custom) ?? kind(left.kind, custom);
  const fieldKeys = [
    ...new Set([
      ...(def?.fields.map((f) => f.key) ?? []),
      ...Object.keys(left.fields),
      ...Object.keys(right.fields),
    ]),
  ].filter((key) => left.fields[key] || right.fields[key]);
  const fileNames = [...new Set([...Object.keys(left.files), ...Object.keys(right.files)])];

  const rows: { label: string; differs: boolean; render: (v: CredentialVersion) => ReactNode }[] = [
    { label: 'Name', differs: left.name !== right.name, render: (v) => textValue(v.name) },
    {
      label: 'Kind',
      differs: left.kind !== right.kind,
      render: (v) => textValue(kindLabel(v.kind, custom)),
    },
    {
      label: 'Provider',
      differs: providerLabel(left) !== providerLabel(right),
      render: (v) => textValue(providerLabel(v)),
    },
    {
      label: 'Tags',
      differs: !same(left.tags, right.tags),
      render: (v) => textValue(tagNames(v)),
    },
    {
      label: 'Environment',
      differs: left.environment !== right.environment,
      render: (v) => textValue(v.environment ? ENVIRONMENT_LABELS[v.environment] : undefined),
    },
    ...fieldKeys.map((key) => {
      const label = def?.fields.find((f) => f.key === key)?.label ?? key;
      return {
        label,
        differs: left.fields[key] !== right.fields[key],
        render: (v: CredentialVersion) =>
          v.fields[key] ? (
            <SecretValue
              value={v.fields[key]}
              label={label}
              secret={secretKeys(v.kind, key)}
              clearAfterSeconds={clear}
            />
          ) : (
            <None />
          ),
      };
    }),
    ...(fileNames.length
      ? [
          {
            label: 'Files',
            differs: !same(
              Object.entries(left.files).map(([n, f]) => [n, f.id]),
              Object.entries(right.files).map(([n, f]) => [n, f.id]),
            ),
            render: (v: CredentialVersion) =>
              Object.keys(v.files).length ? (
                <ul className="flex flex-col">
                  {Object.entries(v.files).map(([name, file]) => (
                    <li key={name} className="flex gap-2">
                      <span className="value min-w-0 truncate text-primary">{name}</span>
                      <span className="tabular text-caption text-secondary">
                        {formatBytes(file.size)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <None />
              ),
          },
        ]
      : []),
    {
      label: 'Expires',
      differs: left.expiresAt !== right.expiresAt,
      render: (v) => textValue(v.expiresAt ? formatDate(v.expiresAt) : undefined),
    },
    {
      label: 'Rotation reminder',
      differs: left.rotateEveryDays !== right.rotateEveryDays,
      render: (v) => textValue(v.rotateEveryDays ? everyDays(v.rotateEveryDays, true) : undefined),
    },
    {
      label: 'Env names',
      differs: !same(left.env, right.env),
      render: (v) =>
        Object.keys(v.env).length ? (
          <span className="value text-callout text-primary [overflow-wrap:anywhere]">
            {Object.entries(v.env)
              .map(([key, name]) =>
                name === ENV_OFF ? `${key.replace(FILE_ENV_PREFIX, '')} not exported` : name,
              )
              .join(', ')}
          </span>
        ) : (
          <None />
        ),
    },
    {
      label: 'Notes',
      differs: left.notes !== right.notes,
      render: (v) =>
        v.notes ? (
          <p className="whitespace-pre-wrap text-primary [overflow-wrap:anywhere]">{v.notes}</p>
        ) : (
          <None />
        ),
    },
    {
      label: 'Deleted',
      differs: Boolean(left.deleted) !== Boolean(right.deleted),
      render: (v) => textValue(v.deleted ? 'Yes' : 'No'),
    },
  ];

  return (
    <section ref={root} className="enter flex flex-col gap-2" aria-label="Comparison">
      <div className="flex items-center justify-between">
        <h3 className="text-(length:--type-group-label-size) font-medium text-secondary">
          Comparing two versions
        </h3>
        <div className="flex items-center gap-1">
          <Button size="small" variant="ghost" onClick={() => setShowAll((all) => !all)}>
            {showAll ? 'Only changes' : 'Show everything'}
          </Button>
          <Button size="small" variant="ghost" onClick={onClear}>
            Done
          </Button>
        </div>
      </div>
      {!showAll && !rows.some((row) => row.differs) && (
        <p className="rounded-card bg-card px-4 py-3 text-secondary">
          These versions hold the same content.
        </p>
      )}
      <div className="grid grid-cols-2 overflow-hidden rounded-card bg-card">
        {[left, right].map((v) => (
          <div
            key={v.versionId}
            className="tabular border-b border-hairline px-4 py-2 text-callout font-medium text-primary"
          >
            {formatDateTime(v.createdAt)}
          </div>
        ))}
        {(showAll ? rows : rows.filter((row) => row.differs)).map((row) => (
          <div
            key={row.label}
            className={cn(
              'col-span-2 grid grid-cols-subgrid border-b border-hairline last:border-b-0',
              row.differs && 'bg-highlight',
            )}
          >
            <div className="col-span-2 flex items-center gap-1.5 px-4 pt-2 text-caption text-secondary">
              {row.label}
              {row.differs && <span className="font-medium text-primary">Changed</span>}
            </div>
            {[left, right].map((v) => (
              <div key={v.versionId} className="min-w-0 px-4 pt-0.5 pb-2">
                {row.render(v)}
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function textValue(value: string | undefined) {
  return value ? <span className="text-primary [overflow-wrap:anywhere]">{value}</span> : <None />;
}

function None() {
  return <span className="text-secondary">None</span>;
}
