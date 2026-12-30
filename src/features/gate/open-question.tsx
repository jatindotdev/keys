import { useEffect, useId, useRef } from 'react';

import { Button } from '@/ui/button';
import type { OpenQuestion as Question } from '@/vault/types';

import { formatDateTime } from '../credential/format';

const BACKUP_DOCS = 'https://github.com/jatindotdev/keys/blob/main/docs/security-model.md#backups';

/** The question in words: a title, what happened, and the button that goes on (absent when nothing opens). */
export function questionText(question: Question): { title: string; text: string; yes?: string } {
  if (question.kind === 'went-back') {
    const { change, seen, server } = question;
    const why = 'It can be a restored backup, or someone tampering.';
    return change === 'older'
      ? {
          title: 'Your vault went back',
          text: `The server has copy ${server.version}, from ${formatDateTime(server.savedAt)}. This device has seen copy ${seen}. ${why}`,
          yes: `Go on with copy ${server.version}`,
        }
      : {
          title: 'Your newest copy changed',
          text: `Copy ${server.version} on the server isn’t the one this device saw. A saved copy never changes by itself. ${why}`,
          yes: `Go on with copy ${server.version}`,
        };
  }
  const { damaged, older, tried } = question;
  const which = `Copy ${damaged.version}, from ${formatDateTime(damaged.savedAt)}, can’t be opened.`;
  if (older) {
    return {
      title: 'Your newest copy is damaged',
      text: `${which} The newest one that opens is copy ${older.version}, from ${formatDateTime(older.savedAt)}.`,
      yes: `Open copy ${older.version}, read only`,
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
 * opens. The text takes focus, not the button, so a second Enter can't answer it.
 */
// @action copy.accept
// @action copy.open-older
export function OpenQuestion({
  question,
  busy,
  onYes,
  onNo,
}: {
  question: Question;
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  const { title, text, yes } = questionText(question);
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
      <p id={`${id}-text`} className="lock-subtitle lock-question text-balance">
        {text}
      </p>
      <div className="lock-slot flex w-full justify-center">
        {yes ? (
          <Button
            variant="primary"
            size="hero"
            focusableWhenDisabled
            disabled={busy}
            className="data-disabled:opacity-(--keys-disabled-opacity)"
            onClick={onYes}
          >
            {yes}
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
      <div className="lock-action lock-question-no">
        <Button variant="ghost" className="text-secondary" disabled={busy} onClick={onNo}>
          Not now
        </Button>
      </div>
    </div>
  );
}
