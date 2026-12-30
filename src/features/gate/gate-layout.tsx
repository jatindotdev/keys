import { useEffect, useRef, type ReactNode } from 'react';

import { cn } from '@/lib/cn';

import { Wordmark } from './wordmark';

/**
 * A full page with one centred column: setup, and replacing the recovery key. `steady` keeps
 * the column as tall as the tallest step, so the heading stays put from step to step.
 */
export function GateLayout({
  children,
  footer,
  steady,
}: {
  children: ReactNode;
  footer?: ReactNode;
  steady?: boolean;
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 py-10 pb-[max(env(safe-area-inset-bottom),var(--space-xxl))]">
      <div
        className={cn(
          'flex w-full max-w-(--size-onboarding-text-width) flex-col gap-6',
          steady && 'min-h-(--keys-recovery-steps-height)',
        )}
      >
        <Wordmark />
        {children}
      </div>
      {footer && <div className="mt-10 text-caption text-secondary">{footer}</div>}
    </main>
  );
}

/** A step's heading. It takes focus as the step appears, so a screen reader starts there. */
export function StepTitle({ children }: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <h1
      ref={title}
      tabIndex={-1}
      className="text-window font-semibold leading-heading text-primary outline-none"
    >
      {children}
    </h1>
  );
}
