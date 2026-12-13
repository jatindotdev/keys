import type { CSSProperties, ReactNode } from 'react';

import type { Environment } from '@/core/model';
import { cn } from '@/lib/cn';

type Tone = 'neutral' | 'warning' | 'danger' | 'good' | 'accent' | 'colour' | 'colourStrong';

const TONES: Record<Tone, string> = {
  neutral: 'bg-card text-secondary',
  warning: 'bg-warning-fill text-warning-text',
  danger: 'bg-danger-fill text-danger',
  good: 'bg-highlight text-good',
  accent: 'bg-highlight text-primary',
  /** A tag colour's tint, from `--tag-tint` and `--tag-fg` (`colourStyle`). */
  colour: 'bg-(--tag-tint) text-(--tag-fg)',
  /** The same colour filled solid, for a chosen filter. */
  colourStrong: 'bg-(--tag-fg) text-(--color-base)',
};

const SIZES = {
  /** In a list row. */
  row: 'h-5 rounded-xs px-1.5',
  /**
   * A small control's height and radius, for a label that is also a filter (the phone's tag
   * chips), matching the environment filter beside it.
   */
  control: 'h-(--keys-phone-chip-height) rounded-control px-(--space-s)',
} as const;

/**
 * A small label: provider, kind, expiry, a status. Never wraps; a label longer than its
 * row (a long tag or provider name) is cut with an ellipsis and keeps its full text as a tooltip.
 */
export function Tag({
  children,
  tone = 'neutral',
  size = 'row',
  className,
  style,
}: {
  children: ReactNode;
  tone?: Tone;
  size?: keyof typeof SIZES;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      style={style}
      title={typeof children === 'string' ? children : undefined}
      className={cn(
        'inline-flex max-w-full shrink-0 items-center gap-1 whitespace-nowrap text-caption font-medium',
        SIZES[size],
        TONES[tone],
        className,
      )}
    >
      {typeof children === 'string' ? <span className="truncate">{children}</span> : children}
    </span>
  );
}

export const ENVIRONMENT_LABELS: Record<Environment, string> = {
  production: 'Production',
  staging: 'Staging',
  development: 'Development',
  test: 'Test',
};

/** Short forms for tight rows, spelled as people say them. */
const COMPACT_LABELS: Record<Environment, string> = {
  production: 'Prod',
  staging: 'Staging',
  development: 'Dev',
  test: 'Test',
};

/**
 * The environment. Production carries a warning-coloured dot so it stands out
 * everywhere without reading as an error (kit gap 4, option recommended).
 */
export function EnvironmentTag({
  environment,
  compact,
}: {
  environment: Environment;
  compact?: boolean;
}) {
  return (
    <Tag>
      {environment === 'production' && (
        <span className="size-1.5 rounded-pill bg-(--color-role-status-warning)" aria-hidden />
      )}
      {compact ? COMPACT_LABELS[environment] : ENVIRONMENT_LABELS[environment]}
    </Tag>
  );
}
