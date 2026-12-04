import { useState, type ReactNode } from 'react';

import { cn } from '@/lib/cn';

/**
 * Shows `render(value)`, and when `value` changes the old version fades out as the new one
 * fades in, both in the same place (Arca's `FadeSwap`). Text that changes length or colour
 * would otherwise snap. Values are compared with `Object.is`, so pass a string or another
 * primitive. The first value appears without a fade. A fade is all it does, so it suits
 * Reduce Motion as it is.
 */
export function FadeSwap<T extends string | number | boolean | null | undefined>({
  value,
  render,
  className,
}: {
  value: T;
  render: (value: T) => ReactNode;
  className?: string;
}) {
  const [shown, setShown] = useState({ value, round: 0 });
  const [leaving, setLeaving] = useState<{ value: T; round: number }[]>([]);
  if (!Object.is(shown.value, value)) {
    setLeaving([...leaving, shown]);
    setShown({ value, round: shown.round + 1 });
  }

  return (
    <div className={cn('fade-swap', className)}>
      {leaving.map((item) => (
        <div
          key={item.round}
          aria-hidden
          className="fade-swap-out"
          onAnimationEnd={() => setLeaving((current) => current.filter((i) => i !== item))}
        >
          {render(item.value)}
        </div>
      ))}
      <div key={shown.round} className={shown.round > 0 ? 'fade-swap-in' : undefined}>
        {render(shown.value)}
      </div>
    </div>
  );
}
