import { Alert02Icon, CheckmarkCircle02Icon, File01Icon } from '@hugeicons/core-free-icons';
import { useState, type ReactNode } from 'react';

import { filePasswordFields, kind, kindLabel, warningDaysFor } from '@/core/kinds';
import type { CustomKind } from '@/core/model';
import { lowerFirst, provider, providerCredential } from '@/core/providers';
import {
  AnswerError,
  answerQuestion,
  APPLE_PURPOSES,
  type ApplePurpose,
  type Candidate,
  type Question,
} from '@/core/recognize';
import { cn } from '@/lib/cn';
import { Button } from '@/ui/button';
import { Checkbox } from '@/ui/checkbox';
import { TextInput } from '@/ui/field';
import { Icon } from '@/ui/icon';
import { Segmented } from '@/ui/segmented';
import { Select } from '@/ui/select';
import { EnvironmentTag, Tag } from '@/ui/tag';

import { formatDate } from '../credential/format';
import { CredentialGlyph } from '../kind-glyph';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** File names beyond this many collapse into "+3 more", so a row stays one glance tall. */
const FILES_SHOWN = 3;

/** One candidate in the review, with the choices made about it. */
export interface ReviewItem {
  candidate: Candidate;
  include: boolean;
  /** Once the name is typed over, answering a question no longer renames it. */
  nameEdited: boolean;
  /** What to do when the name is already taken by one with the same tags. */
  clashChoice: 'skip' | 'new';
}

const CLASH_CHOICES = [
  { value: 'skip', label: 'Skip' },
  { value: 'new', label: 'Add as new' },
] as const;

/** The read expiry date as a tag, toned once it's inside the warning window. */
function ExpiresTag({ iso, warningDays }: { iso: string; warningDays: number }) {
  const [now] = useState(Date.now);
  const days = Math.floor((Date.parse(iso) - now) / MS_PER_DAY);
  const tone = days < 0 ? 'danger' : days <= warningDays ? 'warning' : 'neutral';
  return (
    <Tag tone={tone}>{days < 0 ? `Expired ${formatDate(iso)}` : `Expires ${formatDate(iso)}`}</Tag>
  );
}

/**
 * A candidate's row: include it or not, its name (editable), what it was
 * recognised as, and anything it still needs to know.
 */
export function ReviewRow({
  item,
  clash,
  clashUntagged,
  customKinds,
  warningDays,
  onChange,
  tags,
}: {
  item: ReviewItem;
  /** The name is already used by a credential with the same tags. */
  clash: boolean;
  /** No tags are chosen, so the clash is with an untagged credential. */
  clashUntagged?: boolean;
  customKinds: CustomKind[];
  warningDays: number;
  onChange: (item: ReviewItem) => void;
  /** The row's tag picker; on phones it wraps under the name at full width. */
  tags?: ReactNode;
}) {
  const c = item.candidate;
  const prov = c.provider ? provider(c.provider) : undefined;
  const provCred =
    c.provider && c.providerCredential
      ? providerCredential(c.provider, c.providerCredential)
      : undefined;
  const fileNames = Object.keys(c.files);
  const muted = !item.include;
  const kept = keptPassword(c);

  function answered(next: Candidate) {
    onChange({ ...item, candidate: item.nameEdited ? { ...next, name: c.name } : next });
  }

  return (
    <li className="enter flex gap-3 px-4 py-3 [content-visibility:auto] [contain-intrinsic-size:auto_var(--keys-row-height)]">
      <div className="flex h-8 items-center">
        <Checkbox
          checked={item.include}
          onChange={(include) => onChange({ ...item, include })}
          label={`Import ${c.name}`}
        />
      </div>
      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col gap-1.5 transition-opacity duration-(--motion-duration-hover)',
          // design-ok: a row left out of the import, still editable, so not the disabled look
          muted && 'opacity-50',
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="flex min-w-0 flex-1 basis-48 items-center gap-3">
            <CredentialGlyph version={c} customKinds={customKinds} />
            <input
              value={c.name}
              onChange={(e) =>
                onChange({
                  ...item,
                  nameEdited: true,
                  candidate: { ...c, name: e.currentTarget.value },
                })
              }
              aria-label="Name"
              spellCheck={false}
              className={cn(
                'h-8 min-w-0 flex-1 rounded-sm bg-transparent px-1.5 -ml-1.5 text-body font-medium text-primary outline-none',
                'hover:bg-raised focus-visible:bg-raised focus-visible:outline-(length:--border-focus-ring) focus-visible:outline-focus',
                c.name.trim() === '' && 'outline-(length:--border-focus-ring) outline-danger',
              )}
            />
          </span>
          {tags}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 md:pl-11">
          <Tag tone="accent">{kindLabel(c.kind, customKinds)}</Tag>
          {prov && <Tag>{provCred ? `${prov.name} ${lowerFirst(provCred.label)}` : prov.name}</Tag>}
          {c.environment && <EnvironmentTag environment={c.environment} />}
          {c.expiresAt && (
            <ExpiresTag
              iso={c.expiresAt}
              warningDays={warningDaysFor(c.kind, warningDays, customKinds)}
            />
          )}
          {c.public && <Tag>Publishable</Tag>}
        </div>
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-secondary md:pl-11">
          {fileNames.length > 0 ? (
            <span className="flex min-w-0 items-center gap-1">
              <Icon icon={File01Icon} size="row" />
              <span className="value truncate">
                {fileNames.slice(0, FILES_SHOWN).join(', ')}
                {fileNames.length > FILES_SHOWN && ` +${fileNames.length - FILES_SHOWN} more`}
              </span>
            </span>
          ) : (
            <span className="value truncate">{c.source}</span>
          )}
          {c.note && <span className="first-letter:uppercase">{c.note}</span>}
        </p>
        {kept && (
          <p className="flex items-center gap-1 text-caption text-success md:pl-11">
            <Icon icon={CheckmarkCircle02Icon} size="row" />
            {kept}
          </p>
        )}

        {item.include &&
          c.questions.map((question) => (
            <QuestionForm
              key={question.kind}
              candidate={c}
              question={question}
              onAnswered={answered}
            />
          ))}

        {item.include && clash && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-sm bg-warning-fill px-3 py-2 text-callout text-warning-text md:ml-11">
            <Icon icon={Alert02Icon} size="row" />
            <span className="min-w-0 flex-1">
              {clashUntagged
                ? 'One with no tags already has this name.'
                : 'One with these tags already has this name.'}
            </span>
            {/* On the warning fill the control's own track is too faint; a solid surface keeps it readable. */}
            <span className="rounded-control bg-base">
              <Segmented
                label={`What to do with ${c.name}`}
                value={item.clashChoice}
                onChange={(clashChoice) => onChange({ ...item, clashChoice })}
                options={CLASH_CHOICES}
              />
            </span>
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * Says so when a file's password (checked against it) goes in with the file, so the
 * review shows the keystore won't arrive without what opens it.
 */
function keptPassword(c: Candidate): string | undefined {
  if (c.questions.length > 0 || Object.keys(c.files).length === 0) return undefined;
  const filled = filePasswordFields(c.kind).filter((key) => {
    const field = kind(c.kind)?.fields.find((f) => f.key === key);
    return field?.secret && c.fields[key];
  });
  if (filled.length === 0) return undefined;
  switch (c.kind) {
    case 'android.keystore':
      return filled.length > 1
        ? 'Passwords saved with the keystore.'
        : 'Password saved with the keystore.';
    case 'pkcs12':
      return 'Password saved with the certificate.';
    default:
      return 'Passphrase saved with the key.';
  }
}

/** Where a question is answered: the panel all three question kinds share. */
function QuestionPanel({
  prompt,
  error,
  children,
}: {
  prompt: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div
      className="flex flex-col gap-2 rounded-sm bg-raised px-3 py-2.5 md:ml-11"
      role="group"
      aria-label={prompt}
    >
      <span className="text-callout text-primary">{prompt}</span>
      {children}
      {error && (
        <span role="alert" className="text-caption text-danger">
          {error}
        </span>
      )}
    </div>
  );
}

/**
 * Answers one question inline. Passwords are checked against the file before
 * they're accepted, so a typo shows here rather than after importing.
 */
function QuestionForm({
  candidate,
  question,
  onAnswered,
}: {
  candidate: Candidate;
  question: Question;
  onAnswered: (next: Candidate) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [password, setPassword] = useState('');
  const [keyAlias, setKeyAlias] = useState('');
  const [keyPassword, setKeyPassword] = useState('');

  async function submit(answer: Parameters<typeof answerQuestion>[2]) {
    setBusy(true);
    setError(undefined);
    try {
      onAnswered(await answerQuestion(candidate, question, answer));
    } catch (caught) {
      setError(caught instanceof AnswerError ? caught.message : 'Couldn’t check that. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (question.kind === 'apple-purpose') {
    return (
      <QuestionPanel prompt={question.prompt} error={error}>
        <Select<ApplePurpose | ''>
          label={question.prompt}
          value=""
          onChange={(value) => {
            if (value) void submit(value);
          }}
          options={[
            { value: '', label: 'Choose' },
            ...APPLE_PURPOSES.map((p) => ({ value: p.id, label: p.label })),
          ]}
          className="self-start"
        />
      </QuestionPanel>
    );
  }

  const isKeystore = question.kind === 'keystore';
  return (
    <QuestionPanel prompt={question.prompt} error={error}>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!password) return;
          void submit(
            isKeystore
              ? {
                  storePassword: password,
                  keyAlias: keyAlias.trim() || undefined,
                  keyPassword: keyPassword || undefined,
                }
              : password,
          );
        }}
      >
        <TextInput
          type="password"
          autoComplete="off"
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          placeholder={isKeystore ? 'Store password' : 'Password'}
          aria-label={isKeystore ? 'Store password' : 'Password'}
          className="min-w-0 flex-1 basis-40"
        />
        {isKeystore && (
          <>
            <TextInput
              autoComplete="off"
              spellCheck={false}
              value={keyAlias}
              onChange={(e) => setKeyAlias(e.currentTarget.value)}
              placeholder="Key alias (optional)"
              aria-label="Key alias"
              className="min-w-0 flex-1 basis-40"
            />
            <TextInput
              type="password"
              autoComplete="off"
              value={keyPassword}
              onChange={(e) => setKeyPassword(e.currentTarget.value)}
              placeholder="Key password (if different)"
              aria-label="Key password"
              className="min-w-0 flex-1 basis-40"
            />
          </>
        )}
        <Button type="submit" disabled={!password || busy}>
          {busy ? 'Checking…' : 'Check'}
        </Button>
      </form>
    </QuestionPanel>
  );
}
