import { Copy01Icon, ViewIcon, ViewOffIcon } from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { copySecret } from '@/lib/clipboard';
import { cn } from '@/lib/cn';

import { IconButton } from './button';

/** Hidden values always show this many dots, so the length gives nothing away. */
const HIDDEN_DOTS = 12;

/** Values longer than this are cut in the middle on one line. */
const ONE_LINE_MAX = 64;
const ONE_LINE_KEEP = 28;

function middleCut(value: string): string {
  if (value.length <= ONE_LINE_MAX) return value;
  return `${value.slice(0, ONE_LINE_KEEP)}…${value.slice(-ONE_LINE_KEEP)}`;
}

/**
 * A secret field's value: dots until revealed, copyable without revealing. Press
 * and hold the eye to peek (it hides again on release); a click toggles, for
 * keyboards. Multi-line values (keys, certificates) show as a block.
 */
export function SecretValue({
  value,
  label,
  secret,
  clearAfterSeconds,
  block,
}: {
  value: string;
  label: string;
  secret: boolean;
  clearAfterSeconds: number;
  block?: boolean;
}) {
  const [shown, setShown] = useState(false);
  const [peeking, setPeeking] = useState(false);
  const visible = !secret || shown || peeking;
  const multiline = block ?? value.includes('\n');

  return (
    <div className="group flex min-w-0 items-start gap-1">
      <div
        className={cn(
          'value min-w-0 flex-1 text-body text-primary',
          multiline && visible
            ? 'max-h-48 overflow-auto whitespace-pre rounded-sm bg-card p-2 text-callout'
            : 'truncate py-1',
          !visible && 'tracking-[0.2em] text-secondary select-none',
        )}
        aria-label={visible ? undefined : `${label}, hidden`}
      >
        {visible ? (multiline ? value : middleCut(value)) : '•'.repeat(HIDDEN_DOTS)}
      </div>
      {secret && (
        <IconButton
          icon={visible ? ViewOffIcon : ViewIcon}
          label={shown ? 'Hide' : 'Show'}
          aria-pressed={shown}
          onClick={() => setShown((s) => !s)}
          onPointerDown={(event) => {
            if (event.pointerType !== 'mouse') setPeeking(true);
          }}
          onPointerUp={() => setPeeking(false)}
          onPointerCancel={() => setPeeking(false)}
          onPointerLeave={() => setPeeking(false)}
        />
      )}
      <IconButton
        icon={Copy01Icon}
        label={`Copy ${label.toLowerCase()}`}
        onClick={() =>
          void (secret
            ? copySecret(value, label, clearAfterSeconds)
            : navigator.clipboard.writeText(value))
        }
      />
    </div>
  );
}
