import type { ReactNode } from 'react';

import type { Environment } from '@/core/model';
import { cn } from '@/lib/cn';

type Tone = 'neutral' | 'warning' | 'danger' | 'good' | 'accent';

const TONES: Record<Tone, string> = {
  neutral: 'bg-card text-secondary',
  warning: 'bg-warning-fill text-warning-text',
  danger: 'bg-danger-fill text-danger',
  good: 'bg-highlight text-good',
  accent: 'bg-highlight text-primary',
};

/**
 * A small label: provider, kind, expiry, a status. Never wraps; a label longer than its
 * row (a project or user label) is cut with an ellipsis and keeps its full text as a tooltip.
 */
export function Tag({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: Tone;
  className?: string;
}) {
  return (
    <span
      title={typeof children === 'string' ? children : undefined}
      className={cn(
        'inline-flex h-5 max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-xs px-1.5 text-caption font-medium',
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

/** Lightness and chroma of project dots: readable on both light and dark surfaces. */
const PROJECT_DOT_LIGHTNESS = 0.68;
const PROJECT_DOT_CHROMA = 0.12;

/** A project's coloured dot, from its hue. */
export function ProjectDot({ hue, className }: { hue: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block size-2 shrink-0 rounded-pill', className)}
      style={{ background: `oklch(${PROJECT_DOT_LIGHTNESS} ${PROJECT_DOT_CHROMA} ${hue})` }}
    />
  );
}
