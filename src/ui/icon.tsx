import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';

import { cn } from '@/lib/cn';

export type { IconSvgElement };

/** Icon sizes from the tokens (`size.icon.*`). */
const SIZES = {
  body: 'var(--size-icon-body)',
  row: 'var(--size-icon-row)',
  large: 'var(--size-icon-row-large)',
  sidebar: 'var(--size-icon-sidebar)',
  empty: 'var(--size-icon-empty-state-max)',
  glyph: 'var(--keys-kind-glyph-large)',
  badge: 'var(--keys-kind-badge-icon)',
} as const;

export type IconSize = keyof typeof SIZES;

/** A bundled Hugeicons glyph at a token size, with the token stroke. Decorative unless labelled. */
export function Icon({
  icon,
  size = 'large',
  label,
  className,
}: {
  icon: IconSvgElement;
  size?: IconSize;
  label?: string;
  className?: string;
}) {
  return (
    <HugeiconsIcon
      icon={icon}
      size={SIZES[size]}
      strokeWidth={1.5}
      className={cn('shrink-0', className)}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
    />
  );
}
