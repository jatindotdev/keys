import { ViewIcon, ViewOffIcon } from '@hugeicons/core-free-icons';

import { copyPlain, copySecret } from '@/lib/clipboard';
import { cn } from '@/lib/cn';

import { IconButton } from './button';
import { CopyButton } from './copy-button';
import { Icon } from './icon';
import { MiddleTruncate } from './middle-truncate';
import { useReveal } from './use-reveal';

/** Hidden values always show this many dots, so the length gives nothing away. */
const HIDDEN_DOTS = 12;

/** How much of a one-line value's end always shows when it's cut in the middle. */
const ONE_LINE_TAIL = 8;

/**
 * A secret field's value: dots until revealed, copyable without revealing. A click
 * toggles it; on touch, press and hold the eye to peek. It hides again on its own
 * (`useReveal`). Showing and hiding never changes its size: a value on several
 * lines has a box of one height, hidden or shown, and any other value is one line.
 * `block` marks a field that may hold long text, so its one line scrolls instead
 * of being cut in the middle.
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
  const reveal = useReveal();
  const visible = !secret || reveal.visible;
  const multiline = value.includes('\n');
  const scrolls = !multiline && block && visible;

  return (
    // One line sits centred on its buttons (they're taller on a phone); a box hangs from the top.
    <div className={cn('group flex min-w-0 gap-1', multiline ? 'items-start' : 'items-center')}>
      <div
        className={cn(
          'value min-w-0 flex-1 text-body text-primary',
          multiline
            ? 'overflow-auto whitespace-pre rounded-sm bg-card p-2 text-callout'
            : scrolls
              ? // No scrollbar: one that takes room would make the line taller.
                'overflow-x-auto py-1 whitespace-pre [scrollbar-width:none]'
              : 'truncate py-1',
          // A secret's box keeps one height, so showing it moves nothing.
          multiline && (secret ? 'h-32' : 'max-h-48'),
          !visible && 'tracking-[0.2em] text-secondary select-none',
        )}
        aria-label={visible ? undefined : `${label}, hidden`}
      >
        {/* Keyed on visibility so showing or hiding cross-fades the new text in. */}
        <span key={visible ? 'shown' : 'hidden'} className={cn('swap', visible && 'block')}>
          {!visible ? (
            '•'.repeat(HIDDEN_DOTS)
          ) : multiline || scrolls ? (
            value
          ) : (
            <MiddleTruncate text={value} tail={ONE_LINE_TAIL} />
          )}
        </span>
      </div>
      {secret && <RevealButton visible={visible} reveal={reveal} />}
      <CopyButton
        label={`Copy ${label.toLowerCase()}`}
        onCopy={() =>
          secret ? copySecret(value, label, clearAfterSeconds) : copyPlain(value, label)
        }
      />
    </div>
  );
}

/** The eye that shows and hides a secret, named Show or Hide (plus `label`, when given). */
export function RevealButton({
  visible,
  label,
  reveal,
}: {
  visible: boolean;
  label?: string;
  reveal: ReturnType<typeof useReveal>;
}) {
  const name = reveal.shown ? 'Hide' : 'Show';
  return (
    <IconButton
      icon={visible ? ViewOffIcon : ViewIcon}
      label={label ? `${name} ${label}` : name}
      glyph={
        <span className="grid *:col-start-1 *:row-start-1">
          <Icon icon={ViewIcon} size="large" className={cn('glyph-swap', visible && 'glyph-out')} />
          <Icon
            icon={ViewOffIcon}
            size="large"
            className={cn('glyph-swap', !visible && 'glyph-out')}
          />
        </span>
      }
      {...reveal.buttonProps}
    />
  );
}
