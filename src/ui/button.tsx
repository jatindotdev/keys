import { Button as BaseButton } from '@base-ui/react/button';
import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/lib/cn';

import { Icon, type IconSvgElement } from './icon';
import { Tooltip } from './tooltip';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'regular' | 'small' | 'hero';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-action text-on-action hover:bg-action-hover active:bg-action-pressed font-medium',
  secondary:
    'bg-raised text-primary border border-hairline hover:bg-card active:bg-track font-medium',
  ghost: 'text-primary hover:bg-card active:bg-track',
  danger: 'bg-danger-fill text-danger hover:brightness-95 active:brightness-90 font-medium',
};

const SIZES: Record<Size, string> = {
  regular: 'h-(--size-button-height) px-(--size-button-padding-x) gap-1.5 text-body',
  small: 'h-(--size-button-small-height) px-(--size-button-small-padding-x) gap-1 text-callout',
  hero: 'h-(--size-button-hero-height) min-w-(--size-button-hero-width) px-(--size-button-padding-x) gap-2 text-section',
};

export interface ButtonProps extends Omit<ComponentProps<typeof BaseButton>, 'className'> {
  variant?: Variant;
  size?: Size;
  icon?: IconSvgElement;
  className?: string;
}

/**
 * A button from the kit: primary, secondary, ghost or danger. It gives way on
 * press. On a phone it keeps its size and gets an invisible touch target (`.touch-hit`).
 */
export function Button({
  variant = 'secondary',
  size = 'regular',
  icon,
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <BaseButton
      {...props}
      className={cn(
        'pressable touch-hit inline-flex items-center justify-center whitespace-nowrap rounded-control select-none',
        // Listing transform keeps `.pressable`'s press, which this utility would otherwise replace.
        'transition-[background-color,color,filter,transform] duration-(--keys-duration-press) ease-out',
        'disabled:opacity-(--keys-disabled-opacity) disabled:pointer-events-none',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
    >
      {icon && <Icon icon={icon} size="row" />}
      {children}
    </BaseButton>
  );
}

/**
 * A square button with only a glyph. The label is required: it's the accessible
 * name and the tooltip. On a phone the button is a touch target and draws its desktop
 * square inside it (`.icon-button`).
 */
export function IconButton({
  icon,
  label,
  shortcut,
  className,
  tooltip = true,
  glyph,
  ...props
}: Omit<ComponentProps<typeof BaseButton>, 'className' | 'children'> & {
  icon: IconSvgElement;
  /** Drawn instead of `icon`, for a glyph that changes (see `CopyButton`). */
  glyph?: ReactNode;
  label: string;
  shortcut?: ReactNode;
  className?: string;
  tooltip?: boolean;
}) {
  const button = (
    <BaseButton
      {...props}
      aria-label={label}
      className={cn(
        'pressable icon-button inline-flex size-(--size-glass-toolbar-button-height) items-center justify-center rounded-control text-secondary',
        'hover:bg-card hover:text-primary active:bg-track',
        'transition-[background-color,color,transform] duration-(--keys-duration-press) ease-out',
        'disabled:opacity-(--keys-disabled-opacity) disabled:pointer-events-none max-md:size-(--size-touch-target) max-md:active:bg-transparent',
        className,
      )}
    >
      {glyph ?? <Icon icon={icon} size="large" />}
    </BaseButton>
  );
  return tooltip ? (
    <Tooltip label={label} shortcut={shortcut}>
      {button}
    </Tooltip>
  ) : (
    button
  );
}
