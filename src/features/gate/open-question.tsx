import { useEffect, useId, useRef } from 'react';

import { Button } from '@/ui/button';
import { MAX_LOOK_BACK } from '@/vault/session';
import type { OpenQuestion as Question } from '@/vault/types';

import { formatDateTime } from '../credential/format';

const BACKUP_DOCS = 'https://github.com/jatindotdev/keys/blob/main/docs/security-model.md#backups';

/** What the question's button does: goes on, opens a copy, looks further, or nothing. */
export function questionKey(question: Question): string {
  if (question.kind === 'went-back') return 'went-back';
  return question.older ? 'open' : question.untried > 0 ? 'look' : 'nothing';
}

/** The button that tries the next older copies, `MAX_LOOK_BACK` at a time. */
export function lookFurtherLabel(untried: number): string {
  if (untried > MAX_LOOK_BACK) return `Try the next ${MAX_LOOK_BACK}`;
  return untried === 1 ? 'Try the last one' : `Try the last ${untried}`;
}

interface QuestionText {
  title: string;
  text: string;
  /** The button that goes on. Absent when nothing opens. */
  yes?: string;
  /** The button that tries older copies. Absent when none are left. */
  look?: string;
}

export function questionText(question: Question): QuestionText {
  if (question.kind === 'went-back') {
    const { change, seen, server } = question;
    const why = 'It can be a restored backup, or someone tampering.';
    return change === 'older'
      ? {
          title: 'The server has an older vault',
          text: `The server has copy ${server.version}, from ${formatDateTime(server.savedAt)}. This device has seen copy ${seen}. ${why}`,
          yes: `Go on with copy ${server.version}`,
        }
      : {
          title: 'Your newest copy changed',
          text: `Copy ${server.version} on the server isn’t the one this device saw. A saved copy never changes by itself. ${why}`,
          yes: `Go on with copy ${server.version}`,
        };
  }
  const { damaged, older, tried, untried } = question;
  const which = `Copy ${damaged.version}, from ${formatDateTime(damaged.savedAt)}, can’t be opened.`;
  if (older) {
    return {
      title: 'Your newest copy is damaged',
      text: `${which} The newest one that opens is copy ${older.version}, from ${formatDateTime(older.savedAt)}.`,
      yes: `Open copy ${older.version}, read only`,
    };
  }
  if (untried > 0) {
    return {
      title: 'No copy opened yet',
      text: `${which} The ${tried} copies before it don’t open either. ${untried === 1 ? 'One older copy wasn’t' : `${untried} older ones weren’t`} tried yet.`,
      look: lookFurtherLabel(untried),
    };
  }
  return {
    title: 'No copy of your vault opens',
    text:
      tried === 0
        ? `${which} There is no older one.`
        : `${which} Keys also tried the ${tried === 1 ? 'one' : `${tried} copies`} before it.`,
  };
}

/**
 * What the lock screen shows instead of its button when the vault needs a yes before it
 * opens. The text takes focus, not the button, so a second Enter can't answer it. Key it with
 * `questionKey`, so it takes focus again when the button does something else.
 */
// @action copy.accept
// @action copy.open-older
export function OpenQuestion({
  question,
  busy,
  error,
  onYes,
  onLook,
  onNo,
}: {
  question: Question;
  busy: boolean;
  /** Why looking further failed. */
  error?: string;
  onYes: () => void;
  onLook: () => void;
  onNo: () => void;
}) {
  const { title, text, yes, look } = questionText(question);
  // After possible tampering the easy button is the one that changes nothing.
  const isNoFirst = question.kind === 'went-back';
  const goOn = look ? { label: look, onClick: onLook } : { label: yes, onClick: onYes };
  const main = isNoFirst ? { label: 'Not now', onClick: onNo } : goOn;
  const other = isNoFirst ? { label: yes, onClick: onYes } : { label: 'Not now', onClick: onNo };
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <div
      ref={box}
      role="group"
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-text`}
      className="flex w-full flex-col items-center outline-none"
    >
      <h1 id={`${id}-title`} className="lock-title text-balance">
        {title}
      </h1>
      <p
        id={`${id}-text`}
        aria-live="polite"
        className="lock-subtitle lock-question tabular text-balance"
      >
        {text}
      </p>
      <div className="lock-slot flex w-full justify-center">
        {main.label ? (
          <Button
            variant="primary"
            size="hero"
            focusableWhenDisabled
            disabled={busy}
            className="data-disabled:opacity-(--keys-disabled-opacity)"
            onClick={main.onClick}
          >
            {main.label}
          </Button>
        ) : (
          <a
            href={BACKUP_DOCS}
            target="_blank"
            rel="noopener noreferrer"
            className="text-section text-link hover:underline"
          >
            How to open a backup
          </a>
        )}
      </div>
      <p role="status" className="lock-status">
        {error ? (
          <span data-tone="danger">{error}</span>
        ) : busy && look ? (
          'Trying older copies…'
        ) : (
          <span aria-hidden>&nbsp;</span>
        )}
      </p>
      <div className="lock-action">
        <Button
          variant="ghost"
          className="text-secondary"
          focusableWhenDisabled
          disabled={busy}
          onClick={other.onClick}
        >
          {other.label}
        </Button>
      </div>
    </div>
  );
}
