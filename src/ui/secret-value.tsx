import { ViewIcon, ViewOffIcon } from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { copyPlain, copySecret } from '@/lib/clipboard';
import { cn } from '@/lib/cn';

import { IconButton } from './button';
import { CopyButton } from './copy-button';
import { Icon } from './icon';
import { MiddleTruncate } from './middle-truncate';

/** Hidden values always show this many dots, so the length gives nothing away. */
const HIDDEN_DOTS = 12;

/** How much of a one-line value's end always shows when it's cut in the middle. */
const ONE_LINE_TAIL = 8;

/**
 * A secret field's value: dots until revealed, copyable without revealing. Press
 * and hold the eye to peek (it hides again on release); a click toggles, for
 * keyboards. Multi-line values (keys, certificates) show as a block.
 */
// @action credential.reveal
// @action credential.copy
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
  const asBlock = multiline && visible;

  return (
    // One line sits centred on its buttons (they're taller on a phone); a block hangs from the top.
    <div className={cn('group flex min-w-0 gap-1', asBlock ? 'items-start' : 'items-center')}>
      <div
        className={cn(
          'value min-w-0 flex-1 text-body text-primary',
          asBlock
            ? 'max-h-48 overflow-auto whitespace-pre rounded-sm bg-card p-2 text-callout'
            : 'truncate py-1',
          !visible && 'tracking-[0.2em] text-secondary select-none',
        )}
        aria-label={visible ? undefined : `${label}, hidden`}
      >
        {/* Keyed on visibility so showing or hiding cross-fades the new text in. */}
        <span key={visible ? 'shown' : 'hidden'} className={cn('swap', visible && 'block')}>
          {!visible ? (
            '•'.repeat(HIDDEN_DOTS)
          ) : multiline ? (
            value
          ) : (
            <MiddleTruncate text={value} tail={ONE_LINE_TAIL} />
          )}
        </span>
      </div>
      {secret && (
        <IconButton
          icon={visible ? ViewOffIcon : ViewIcon}
          label={shown ? 'Hide' : 'Show'}
          aria-pressed={shown}
          glyph={
            <span className="grid *:col-start-1 *:row-start-1">
              <Icon
                icon={ViewIcon}
                size="large"
                className={cn('glyph-swap', visible && 'glyph-out')}
              />
              <Icon
                icon={ViewOffIcon}
                size="large"
                className={cn('glyph-swap', !visible && 'glyph-out')}
              />
            </span>
          }
          onClick={() => setShown((s) => !s)}
          onPointerDown={(event) => {
            if (event.pointerType !== 'mouse') setPeeking(true);
          }}
          onPointerUp={() => setPeeking(false)}
          onPointerCancel={() => setPeeking(false)}
          onPointerLeave={() => setPeeking(false)}
        />
      )}
      <CopyButton
        label={`Copy ${label.toLowerCase()}`}
        onCopy={() =>
          secret ? copySecret(value, label, clearAfterSeconds) : copyPlain(value, label)
        }
      />
    </div>
  );
}
