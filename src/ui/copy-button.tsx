import { Copy01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import { useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/cn';

import { IconButton } from './button';
import { Icon } from './icon';

/** How long the tick stays: the kit's `motion.duration.confirm`, read from the tokens. */
function confirmMs(): number {
  return Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--motion-duration-confirm'),
  );
}

/**
 * A copy button that answers in place: its glyph turns into a tick for a moment
 * after a copy that worked, right where the person is looking. `onCopy` resolves
 * to whether the copy worked (`copySecret` and `copyPlain` do).
 */
export function CopyButton({ label, onCopy }: { label: string; onCopy: () => Promise<boolean> }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    if (!(await onCopy())) return;
    clearTimeout(timer.current);
    setCopied(true);
    timer.current = setTimeout(() => setCopied(false), confirmMs());
  }

  return (
    <IconButton
      icon={Copy01Icon}
      label={label}
      onClick={() => void copy()}
      glyph={
        <span className="grid *:col-start-1 *:row-start-1">
          <Icon
            icon={Copy01Icon}
            size="large"
            className={cn('glyph-swap', copied && 'glyph-out')}
          />
          <Icon
            icon={Tick02Icon}
            size="large"
            className={cn('glyph-swap text-success', !copied && 'glyph-out')}
          />
        </span>
      }
    />
  );
}
